// Sincronización de SOLO LECTURA: PRISMA (API) -> tablas prisma_* de MIDAS.
// Solo borra el detalle de ejecuciones de un mes ya cerrado, después de guardar su resumen (prisma_ejecucion_cierre).
// Regla de la base: SIN llaves foráneas.

const { crearClientePrisma, ambienteConfigurado, ErrorPrisma } = require("./prismaApi");

const ZONA_PRISMA = "America/Santiago"; // PRISMA corta los días de ejecuciones en esta zona
const CLAVE_BLOQUEO = 734120934;        // pg_advisory_lock: una sola sincronización entre procesos y réplicas
const REVISAR_CADA_MS = 10 * 60 * 1000;
const MESES_MEDICIONES = 12;            // mes actual y los 12 anteriores
const SOLAPE_ENTRADAS_MS = 5 * 60 * 1000;
const DIAS_RELECTURA_DETALLE = 7;
const MARGEN_CIERRE_MS = 60 * 60 * 1000;

async function prepararTablasPrisma(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS public.prisma_iniciativa (
        codigo               VARCHAR(40) PRIMARY KEY,
        nombre               TEXT,
        estado               VARCHAR(50),
        nivel                VARCHAR(20),
        pais                 VARCHAR(20),
        torre                VARCHAR(40),
        cliente              VARCHAR(40),
        tipo                 TEXT,
        categoria            TEXT,
        fecha_implementacion DATE,
        fecha_entrada        TIMESTAMPTZ,
        ultima_modificacion  VARCHAR(40),
        detalle              JSONB,
        detalle_modificacion VARCHAR(40),
        detalle_leido_en     TIMESTAMPTZ,
        fuera_de_alcance_en  TIMESTAMPTZ,
        motivo_salida        VARCHAR(40),
        creado_en            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        visto_en             TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    // Id entero con el que las métricas y variables de MIDAS se enlazan al proyecto. Empieza lejos de los ids de la copia.
    await pool.query("CREATE SEQUENCE IF NOT EXISTS public.prisma_proyecto_id_seq AS INTEGER START 1000000");
    await pool.query(`ALTER TABLE public.prisma_iniciativa
        ADD COLUMN IF NOT EXISTS proyecto_id INTEGER NOT NULL DEFAULT nextval('public.prisma_proyecto_id_seq')`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS prisma_iniciativa_proyecto_uq
        ON public.prisma_iniciativa (proyecto_id)`);
    // Una versión reemplazada se conserva con no_vigente_en; solo hay una vigente por período
    await pool.query(`CREATE TABLE IF NOT EXISTS public.prisma_medicion (
        id            SERIAL PRIMARY KEY,
        codigo        VARCHAR(40) NOT NULL,
        periodo_desde DATE NOT NULL,
        periodo_hasta DATE NOT NULL,
        estado_hh     VARCHAR(20),
        hh_reales     NUMERIC(18,4),
        datos         JSONB NOT NULL,
        leido_en      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        no_vigente_en TIMESTAMPTZ
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS prisma_medicion_vigente_uq
        ON public.prisma_medicion (codigo, periodo_desde, periodo_hasta) WHERE no_vigente_en IS NULL`);
    await pool.query(`CREATE TABLE IF NOT EXISTS public.prisma_ejecucion (
        id               BIGSERIAL PRIMARY KEY,
        codigo           VARCHAR(40) NOT NULL,
        dia              DATE NOT NULL,
        fecha_ejecucion  TIMESTAMPTZ,
        fecha_recepcion  TIMESTAMPTZ,
        tiempo_ejecucion DOUBLE PRECISION,
        estatus          VARCHAR(20),
        cantidad         NUMERIC(18,4),
        detalle          JSONB
    )`);
    await pool.query("CREATE INDEX IF NOT EXISTS prisma_ejecucion_codigo_dia_idx ON public.prisma_ejecucion (codigo, dia)");
    // Ejecuciones del día en curso: provisionales, se reemplazan en cada lectura y, al cerrar el día, por la lectura final
    await pool.query("ALTER TABLE public.prisma_ejecucion ADD COLUMN IF NOT EXISTS provisional BOOLEAN NOT NULL DEFAULT false");
    // Marca de lectura: un par (código, día) marcado no se vuelve a insertar. Es la idempotencia de las ejecuciones,
    // porque PRISMA no entrega un identificador por fila.
    await pool.query(`CREATE TABLE IF NOT EXISTS public.prisma_ejecucion_lote (
        codigo   VARCHAR(40) NOT NULL,
        dia      DATE NOT NULL,
        estado   VARCHAR(10) NOT NULL CHECK (estado IN ('COMPLETO', 'DEPURADO')),
        filas    INTEGER,
        leido_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (codigo, dia)
    )`);
    // Resultado guardado de cada mes cerrado, por iniciativa. El detalle de las ejecuciones se conserva un mes:
    // al cerrar el mes, sus filas se resumen aquí y se borran de prisma_ejecucion (en la misma transacción).
    await pool.query(`CREATE TABLE IF NOT EXISTS public.prisma_ejecucion_cierre (
        codigo           VARCHAR(40) NOT NULL,
        mes              DATE NOT NULL,
        total            INTEGER NOT NULL DEFAULT 0,
        exitosas         INTEGER NOT NULL DEFAULT 0,
        fallidas         INTEGER NOT NULL DEFAULT 0,
        parciales        INTEGER NOT NULL DEFAULT 0,
        canceladas       INTEGER NOT NULL DEFAULT 0,
        timeout          INTEGER NOT NULL DEFAULT 0,
        cantidad         NUMERIC(18,4),
        duracion_total   DOUBLE PRECISION,
        ultima_ejecucion TIMESTAMPTZ,
        dias_leidos      INTEGER NOT NULL DEFAULT 0,
        cerrado_en       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (codigo, mes)
    )`);
    // Casos y duración solo de las exitosas: con ellos se calcula el tiempo ahorrado del mes cerrado
    await pool.query(`ALTER TABLE public.prisma_ejecucion_cierre
        ADD COLUMN IF NOT EXISTS cantidad_exitosas NUMERIC(18,4),
        ADD COLUMN IF NOT EXISTS duracion_exitosas DOUBLE PRECISION`);
    await pool.query(`CREATE TABLE IF NOT EXISTS public.prisma_sincronizacion (
        id            SERIAL PRIMARY KEY,
        inicio        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        fin           TIMESTAMPTZ,
        estado        VARCHAR(15) NOT NULL DEFAULT 'en_curso',
        error_codigo  VARCHAR(100),
        error_mensaje VARCHAR(500),
        resumen       JSONB
    )`);
}

// ---------- FECHAS ----------
const formatoDia = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA_PRISMA, year: "numeric", month: "2-digit", day: "2-digit"
});
const diaPrisma = instante => formatoDia.format(instante); // AAAA-MM-DD

function sumarDias(dia, n) {
    const f = new Date(dia + "T00:00:00Z");
    f.setUTCDate(f.getUTCDate() + n);
    return f.toISOString().slice(0, 10);
}

function primerDiaMes(dia, desplazamiento) {
    const [anio, mes] = dia.split("-").map(Number);
    return new Date(Date.UTC(anio, mes - 1 + desplazamiento, 1)).toISOString().slice(0, 10);
}

// Días que se leen: desde el inicio del mes anterior (retención de PRISMA) hasta el último día ya cerrado
function diasRecuperables(ahora) {
    const ultimo = sumarDias(diaPrisma(new Date(ahora.getTime() - MARGEN_CIERRE_MS)), -1);
    const dias = [];
    for (let d = primerDiaMes(diaPrisma(ahora), -1); d <= ultimo; d = sumarDias(d, 1)) dias.push(d);
    return dias;
}

// Días aún abiertos (después del último día cerrado, hasta hoy): sus ejecuciones se leen como provisionales
function diasEnCurso(ahora) {
    const hoy = diaPrisma(ahora);
    const dias = [];
    for (let d = sumarDias(sumarDias(diaPrisma(new Date(ahora.getTime() - MARGEN_CIERRE_MS)), -1), 1); d <= hoy; d = sumarDias(d, 1)) dias.push(d);
    return dias;
}

// ---------- CIERRE MENSUAL DE EJECUCIONES ----------
// Un mes (anterior al actual) se cierra para una iniciativa cuando ya se leyó su último día, o cuando es más antiguo
// que el mes anterior (PRISMA ya lo depuró y no queda nada por leer). Si llegan filas tardías de un mes cerrado,
// se suman a su cierre. Todo en una sola sentencia: lo que se borra es exactamente lo que se resume.
async function cerrarMesesEjecuciones(pool, ahora = new Date()) {
    const hoy = diaPrisma(ahora);
    const mesActual = primerDiaMes(hoy, 0);
    const mesAnterior = primerDiaMes(hoy, -1);
    const cerrable = (alias) => `(${alias}.dia < $1::date AND (${alias}.dia < $2::date OR EXISTS (
            SELECT 1 FROM public.prisma_ejecucion_lote l
            WHERE l.codigo = ${alias}.codigo
              AND l.dia = (date_trunc('month', ${alias}.dia) + interval '1 month - 1 day')::date)))`;
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const resumidas = await client.query(`
            WITH borradas AS (
                DELETE FROM public.prisma_ejecucion e WHERE ${cerrable("e")}
                RETURNING e.codigo, e.dia, e.fecha_ejecucion, e.tiempo_ejecucion, e.estatus, e.cantidad
            )
            INSERT INTO public.prisma_ejecucion_cierre AS c
                (codigo, mes, total, exitosas, fallidas, parciales, canceladas, timeout, cantidad, duracion_total, ultima_ejecucion,
                 cantidad_exitosas, duracion_exitosas)
            SELECT codigo, date_trunc('month', dia)::date, COUNT(*),
                   COUNT(*) FILTER (WHERE estatus = 'EXITOSA'), COUNT(*) FILTER (WHERE estatus = 'FALLIDA'),
                   COUNT(*) FILTER (WHERE estatus = 'PARCIAL'), COUNT(*) FILTER (WHERE estatus = 'CANCELADA'),
                   COUNT(*) FILTER (WHERE estatus = 'TIMEOUT'), SUM(cantidad), SUM(tiempo_ejecucion), MAX(fecha_ejecucion),
                   SUM(cantidad) FILTER (WHERE estatus = 'EXITOSA'), SUM(tiempo_ejecucion) FILTER (WHERE estatus = 'EXITOSA')
            FROM borradas GROUP BY 1, 2
            ON CONFLICT (codigo, mes) DO UPDATE SET
                total = c.total + EXCLUDED.total, exitosas = c.exitosas + EXCLUDED.exitosas,
                fallidas = c.fallidas + EXCLUDED.fallidas, parciales = c.parciales + EXCLUDED.parciales,
                canceladas = c.canceladas + EXCLUDED.canceladas, timeout = c.timeout + EXCLUDED.timeout,
                cantidad = CASE WHEN c.cantidad IS NULL AND EXCLUDED.cantidad IS NULL THEN NULL
                                ELSE COALESCE(c.cantidad, 0) + COALESCE(EXCLUDED.cantidad, 0) END,
                duracion_total = COALESCE(c.duracion_total, 0) + COALESCE(EXCLUDED.duracion_total, 0),
                ultima_ejecucion = GREATEST(c.ultima_ejecucion, EXCLUDED.ultima_ejecucion),
                cantidad_exitosas = CASE WHEN c.cantidad_exitosas IS NULL AND EXCLUDED.cantidad_exitosas IS NULL THEN NULL
                                ELSE COALESCE(c.cantidad_exitosas, 0) + COALESCE(EXCLUDED.cantidad_exitosas, 0) END,
                duracion_exitosas = CASE WHEN c.duracion_exitosas IS NULL AND EXCLUDED.duracion_exitosas IS NULL THEN NULL
                                ELSE COALESCE(c.duracion_exitosas, 0) + COALESCE(EXCLUDED.duracion_exitosas, 0) END,
                cerrado_en = NOW()`, [mesActual, mesAnterior]);
        // Meses leídos sin ninguna ejecución: también quedan cerrados, en cero
        const vacios = await client.query(`
            INSERT INTO public.prisma_ejecucion_cierre (codigo, mes)
            SELECT DISTINCT l.codigo, date_trunc('month', l.dia)::date FROM public.prisma_ejecucion_lote l
            WHERE l.estado = 'COMPLETO' AND ${cerrable("l")}
            ON CONFLICT DO NOTHING`, [mesActual, mesAnterior]);
        await client.query(`
            UPDATE public.prisma_ejecucion_cierre c SET dias_leidos = x.dias
            FROM (SELECT codigo, date_trunc('month', dia)::date AS mes, COUNT(*)::int AS dias
                  FROM public.prisma_ejecucion_lote WHERE estado = 'COMPLETO' AND dia < $1::date GROUP BY 1, 2) x
            WHERE c.codigo = x.codigo AND c.mes = x.mes AND c.dias_leidos <> x.dias`, [mesActual]);
        await client.query("COMMIT");
        return { meses: resumidas.rowCount + vacios.rowCount };
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function crearSincronizacionPrisma({
    pool,
    crearCliente = () => crearClientePrisma(),
    idsExistentes = async () => new Map(), // código -> id que MIDAS ya usaba para ese proyecto
    ambiente = () => ambienteConfigurado(),
    registrarLog = async () => {},
    alTerminar = () => {},
    ahora = () => new Date(),
    alLeerDiaEnCurso = () => {} // tras la lectura ligera del día en curso (cada revisión)
}) {
    async function transaccion(trabajo) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const r = await trabajo(client);
            await client.query("COMMIT");
            return r;
        } catch (error) {
            await client.query("ROLLBACK").catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    }

    // Map codigo -> fila. Lanza si la lectura no es completa y válida.
    async function leerInventario(cliente) {
        const mapa = new Map();
        for (const fila of await cliente.iniciativas()) {
            if (!fila || typeof fila.codigo !== "string" || !fila.codigo || mapa.has(fila.codigo)) {
                throw new ErrorPrisma("RESPUESTA_INVALIDA", "El inventario trae una iniciativa sin código o repetida.");
            }
            mapa.set(fila.codigo, fila);
        }
        return mapa;
    }

    async function guardarIniciativa(client, f, conocidos, previos) {
        // Los proyectos que MIDAS ya conocía conservan su id, para no desenlazar sus métricas
        const idPrevio = conocidos.has(f.codigo) ? null : previos.get(f.codigo.toUpperCase()) || null;
        await client.query(
            `INSERT INTO public.prisma_iniciativa (codigo, nombre, estado, nivel, pais, torre, cliente, tipo, categoria,
                fecha_implementacion, fecha_entrada, ultima_modificacion, proyecto_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
                COALESCE($13::integer, nextval('public.prisma_proyecto_id_seq')::integer))
             ON CONFLICT (codigo) DO UPDATE SET
                nombre = EXCLUDED.nombre, estado = EXCLUDED.estado, nivel = EXCLUDED.nivel, pais = EXCLUDED.pais,
                torre = EXCLUDED.torre, cliente = EXCLUDED.cliente, tipo = EXCLUDED.tipo,
                categoria = EXCLUDED.categoria, fecha_implementacion = EXCLUDED.fecha_implementacion,
                fecha_entrada = EXCLUDED.fecha_entrada, ultima_modificacion = EXCLUDED.ultima_modificacion,
                fuera_de_alcance_en = NULL, motivo_salida = NULL, visto_en = NOW(),
                detalle_modificacion = CASE WHEN prisma_iniciativa.fuera_de_alcance_en IS NULL
                    AND prisma_iniciativa.fecha_entrada IS NOT DISTINCT FROM EXCLUDED.fecha_entrada
                    THEN prisma_iniciativa.detalle_modificacion END`, // si reingresó, se vuelve a pedir el detalle
            [f.codigo, f.nombre, f.estado, f.nivel, f.pais, f.torre, f.cliente, f.tipo, f.categoria,
                f.fecha_implementacion, f.fecha_entrada, f.ultima_modificacion, idPrevio]);
    }

    const codigosConocidos = async client =>
        new Set((await client.query("SELECT codigo FROM public.prisma_iniciativa")).rows.map(r => r.codigo));

    // ---------- 1. INVENTARIO ----------
    async function reconciliar(cliente, inventario) {
        const activas = (await pool.query(
            "SELECT codigo FROM public.prisma_iniciativa WHERE fuera_de_alcance_en IS NULL")).rows.map(r => r.codigo);
        if (!inventario.size && activas.length) {
            throw new ErrorPrisma("INVENTARIO_VACIO", "PRISMA devolvió un inventario vacío; no se marcó ninguna salida.");
        }
        const ausentes = activas.filter(codigo => !inventario.has(codigo));

        // /salidas solo aporta la fecha y el motivo de las bajas; quién salió lo decide el inventario completo
        const bajas = new Map();
        if (ausentes.length) {
            const ultima = await pool.query(
                "SELECT MAX(inicio) - INTERVAL '5 minutes' AS desde FROM public.prisma_sincronizacion WHERE estado = 'exito'");
            const desde = ultima.rows[0].desde || new Date(0);
            for (const s of await cliente.salidas(desde.toISOString())) {
                if (s.motivo === "BAJA") bajas.set(s.codigo, s.fecha); // un motivo desconocido se ignora
            }
        }

        const previos = await idsExistentes();
        await transaccion(async client => {
            const conocidos = await codigosConocidos(client);
            for (const f of inventario.values()) await guardarIniciativa(client, f, conocidos, previos);
            for (const codigo of ausentes) {
                await client.query(
                    `UPDATE public.prisma_iniciativa
                     SET fuera_de_alcance_en = COALESCE($2::timestamptz, NOW()), motivo_salida = $3 WHERE codigo = $1`,
                    [codigo, bajas.get(codigo) || null, bajas.has(codigo) ? "BAJA" : "NO_VISIBLE"]);
            }
        });
        return { visibles: inventario.size, salidas: ausentes.length };
    }

    // Lo ya procesado antes de esta lectura: código -> fecha_entrada, y el último instante de entrada
    async function entradasVistas() {
        const filas = (await pool.query("SELECT codigo, fecha_entrada FROM public.prisma_iniciativa WHERE fuera_de_alcance_en IS NULL")).rows;
        const instantes = filas.map(f => f.fecha_entrada).filter(Boolean).map(f => f.getTime());
        return { porCodigo: new Map(filas.map(f => [f.codigo, f.fecha_entrada && f.fecha_entrada.getTime()])),
            ultimo: instantes.length ? Math.max(...instantes) : null };
    }

    // Apoyo del inventario: se retrocede 5 minutos y se descarta por código lo ya procesado. Una iniciativa que entró
    // mientras se leía el inventario se agrega; ninguna se da de baja por esta vía.
    async function sincronizarEntradas(cliente, inventario, vistas) {
        if (vistas.ultimo === null) return { omitida: "primera lectura: el inventario completo ya trae todas" };
        const filas = await cliente.entradas(new Date(vistas.ultimo - SOLAPE_ENTRADAS_MS).toISOString());
        const nuevas = new Map();
        for (const f of filas) {
            if (!f || typeof f.codigo !== "string" || !f.codigo) {
                throw new ErrorPrisma("RESPUESTA_INVALIDA", "Las entradas traen una iniciativa sin código.");
            }
            // Mismo código con otra fecha de entrada es un reingreso, no un repetido
            if (!vistas.porCodigo.has(f.codigo) || vistas.porCodigo.get(f.codigo) !== Date.parse(f.fecha_entrada)) nuevas.set(f.codigo, f);
        }
        const fueraDelInventario = [...nuevas.values()].filter(f => !inventario.has(f.codigo));
        if (fueraDelInventario.length) {
            const previos = await idsExistentes();
            await transaccion(async client => {
                const conocidos = await codigosConocidos(client);
                for (const f of fueraDelInventario) await guardarIniciativa(client, f, conocidos, previos);
            });
            fueraDelInventario.forEach(f => inventario.set(f.codigo, f));
        }
        return { leidas: filas.length, nuevas: nuevas.size, agregadas: fueraDelInventario.length };
    }

    // ---------- 2. EJECUCIONES ----------
    // Por cada día cerrado se comprueba el inventario antes y después: solo se marca lo que fue visible todo el tiempo.
    async function sincronizarEjecuciones(cliente, inventario) {
        const resumen = { filas: 0, lotes: 0, depurados: 0 };
        const dias = diasRecuperables(ahora());
        if (!dias.length) return resumen;
        const marcados = new Set((await pool.query(
            "SELECT codigo, dia::text AS dia FROM public.prisma_ejecucion_lote WHERE dia >= $1::date", [dias[0]]
        )).rows.map(r => r.dia + "|" + r.codigo));

        let antes = inventario;
        for (const dia of dias) {
            const codigos = [...antes.keys()].filter(c => !marcados.has(dia + "|" + c));
            if (!codigos.length) continue;

            const filas = [];
            let depurado = false;
            try {
                if (codigos.length === antes.size) {
                    filas.push(...await cliente.ejecuciones({ dia }));
                } else {
                    for (const codigo of codigos) filas.push(...await cliente.ejecuciones({ dia, iniciativa: codigo }));
                }
            } catch (error) {
                if (error.codigo !== "PERIODO_DEPURADO") throw error;
                depurado = true; // hueco conocido: no es lo mismo que "cero ejecuciones"
            }

            const despues = await leerInventario(cliente);
            const confirmados = codigos.filter(c => despues.has(c) &&
                despues.get(c).fecha_entrada === antes.get(c).fecha_entrada);
            antes = despues;
            if (!confirmados.length) continue;

            const porCodigo = new Map(confirmados.map(c => [c, []]));
            if (!depurado) filas.forEach(f => { if (porCodigo.has(f.codigo_iniciativa)) porCodigo.get(f.codigo_iniciativa).push(f); });

            await transaccion(async client => {
                for (const [codigo, propias] of porCodigo) {
                    const marca = await client.query(
                        `INSERT INTO public.prisma_ejecucion_lote (codigo, dia, estado, filas) VALUES ($1, $2, $3, $4)
                         ON CONFLICT DO NOTHING RETURNING 1`,
                        [codigo, dia, depurado ? "DEPURADO" : "COMPLETO", depurado ? null : propias.length]);
                    if (!marca.rowCount) continue; // ya estaba leído
                    // Lo provisional de ese día se reemplaza por la lectura final del día cerrado
                    await client.query("DELETE FROM public.prisma_ejecucion WHERE codigo = $1 AND dia = $2 AND provisional", [codigo, dia]);
                    if (depurado) { resumen.depurados++; continue; }
                    resumen.lotes++;
                    for (const f of propias) {
                        await client.query(
                            `INSERT INTO public.prisma_ejecucion (codigo, dia, fecha_ejecucion, fecha_recepcion,
                                tiempo_ejecucion, estatus, cantidad, detalle) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                            [codigo, dia, f.fecha_ejecucion, f.fecha_recepcion, f.tiempo_ejecucion, f.estatus_ejecucion,
                                f.cantidad, f.detalle === null || f.detalle === undefined ? null : JSON.stringify(f.detalle)]);
                        resumen.filas++;
                    }
                }
            });
        }
        return resumen;
    }

    // ---------- 2b. EJECUCIONES DEL DÍA EN CURSO ----------
    // Se leen completas en cada pasada y reemplazan a las provisionales anteriores; no se marcan como leídas,
    // así que el día se vuelve a leer completo (y definitivo) cuando cierra.
    async function sincronizarDiaEnCurso(cliente, inventario) {
        const dias = diasEnCurso(ahora());
        const filas = [];
        for (const dia of dias) filas.push(...(await cliente.ejecuciones({ dia })).map(f => ({ ...f, dia })));
        const marcados = new Set((await pool.query(
            "SELECT codigo, dia::text AS dia FROM public.prisma_ejecucion_lote WHERE dia = ANY($1::date[])", [dias]
        )).rows.map(r => r.dia + "|" + r.codigo));
        const propias = filas.filter(f => inventario.has(f.codigo_iniciativa) && !marcados.has(f.dia + "|" + f.codigo_iniciativa));
        await transaccion(async client => {
            await client.query("DELETE FROM public.prisma_ejecucion WHERE provisional AND dia = ANY($1::date[])", [dias]);
            for (const f of propias) {
                await client.query(
                    `INSERT INTO public.prisma_ejecucion (codigo, dia, fecha_ejecucion, fecha_recepcion,
                        tiempo_ejecucion, estatus, cantidad, detalle, provisional) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)`,
                    [f.codigo_iniciativa, f.dia, f.fecha_ejecucion, f.fecha_recepcion, f.tiempo_ejecucion, f.estatus_ejecucion,
                        f.cantidad, f.detalle === null || f.detalle === undefined ? null : JSON.stringify(f.detalle)]);
            }
        });
        return { dias, filas: propias.length };
    }

    // ---------- 3. MEDICIONES ----------
    async function sincronizarMediciones(cliente, inventario) {
        const hoy = diaPrisma(ahora());
        const desde = primerDiaMes(hoy, -MESES_MEDICIONES);
        const hasta = sumarDias(primerDiaMes(hoy, 1), -1);
        const filas = await cliente.mediciones({ desde, hasta });
        const despues = await leerInventario(cliente);
        const resumen = { leidas: filas.length, nuevas: 0, reemplazadas: 0, retiradas: 0 };

        await transaccion(async client => {
            const recibidas = new Set();
            for (const f of filas) {
                const clave = [f.codigo_iniciativa, f.periodo_desde, f.periodo_hasta];
                recibidas.add(clave.join("|"));
                const datos = JSON.stringify(f);
                const actual = await client.query(
                    `SELECT id, datos = $4::jsonb AS igual FROM public.prisma_medicion
                     WHERE codigo = $1 AND periodo_desde = $2 AND periodo_hasta = $3 AND no_vigente_en IS NULL`,
                    [...clave, datos]);
                if (actual.rowCount && actual.rows[0].igual) continue;
                if (actual.rowCount) {
                    await client.query("UPDATE public.prisma_medicion SET no_vigente_en = NOW() WHERE id = $1", [actual.rows[0].id]);
                    resumen.reemplazadas++;
                } else {
                    resumen.nuevas++;
                }
                await client.query(
                    `INSERT INTO public.prisma_medicion (codigo, periodo_desde, periodo_hasta, estado_hh, hh_reales, datos)
                     VALUES ($1,$2,$3,$4,$5,$6)`, [...clave, f.estado_hh, f.hh_reales, datos]);
            }

            // Ya no vigente en PRISMA (se conserva la fila). Solo si la iniciativa siguió visible: una baja oculta sus mediciones
            const guardadas = await client.query(
                `SELECT id, codigo, periodo_desde::text AS d, periodo_hasta::text AS h FROM public.prisma_medicion
                 WHERE no_vigente_en IS NULL AND periodo_desde BETWEEN $1::date AND $2::date`, [desde, hasta]);
            for (const g of guardadas.rows) {
                const visible = inventario.has(g.codigo) && despues.has(g.codigo) &&
                    inventario.get(g.codigo).fecha_entrada === despues.get(g.codigo).fecha_entrada;
                if (!visible || recibidas.has([g.codigo, g.d, g.h].join("|"))) continue;
                await client.query("UPDATE public.prisma_medicion SET no_vigente_en = NOW() WHERE id = $1", [g.id]);
                resumen.retiradas++;
            }
        });
        return resumen;
    }

    // ---------- 4. DETALLES ----------
    // Se pide lo que cambió según ultima_modificacion y, por seguridad, lo que lleva 7 días sin releerse:
    // un cambio de catálogo (nombre de un cliente o tecnología) no mueve ultima_modificacion
    async function sincronizarDetalles(cliente, inventario) {
        const resumen = { leidos: 0, no_encontrados: 0 };
        const pendientes = await pool.query(
            `SELECT codigo FROM public.prisma_iniciativa
             WHERE fuera_de_alcance_en IS NULL AND codigo = ANY($1::text[])
               AND (detalle IS NULL OR detalle_modificacion IS DISTINCT FROM ultima_modificacion
                    OR detalle_leido_en < NOW() - make_interval(days => ${DIAS_RELECTURA_DETALLE}))
             ORDER BY codigo`, [[...inventario.keys()]]);
        for (const { codigo } of pendientes.rows) {
            let detalle;
            try {
                detalle = await cliente.detalle(codigo);
            } catch (error) {
                if (error.codigo !== "INICIATIVA_NO_ENCONTRADA") throw error;
                resumen.no_encontrados++; // salió entre medias: lo resuelve el próximo inventario
                continue;
            }
            if (detalle.codigo !== codigo) throw new ErrorPrisma("RESPUESTA_INVALIDA", "El detalle no corresponde al código pedido.");
            await pool.query(
                `UPDATE public.prisma_iniciativa SET detalle = $2, detalle_modificacion = $3, detalle_leido_en = NOW()
                 WHERE codigo = $1`, [codigo, JSON.stringify(detalle), detalle.ultima_modificacion]);
            resumen.leidos++;
        }
        return resumen;
    }

    const describir = error => error instanceof ErrorPrisma
        ? { codigo: error.codigo.slice(0, 100), mensaje: error.message.slice(0, 500), estado: error.estado, red: error.reintentable }
        : { codigo: "ERROR_INTERNO", mensaje: "Error interno de MIDAS (" + (error.code || error.name || "error") + ").", estado: null };

    async function ejecutarFases() {
        const resumen = { ambiente: ambiente() }, errores = []; // de qué instancia vino esta lectura
        try {
            const cliente = crearCliente();
            const inventario = await leerInventario(cliente);
            const vistas = await entradasVistas();
            resumen.inventario = await reconciliar(cliente, inventario);
            // Una fase que falla no impide las demás; ejecuciones va antes que el resto porque PRISMA las depura
            for (const [nombre, fase] of [["entradas", (c, i) => sincronizarEntradas(c, i, vistas)], ["ejecuciones", sincronizarEjecuciones],
                ["dia_en_curso", sincronizarDiaEnCurso], ["mediciones", sincronizarMediciones],
                ["detalles", sincronizarDetalles]]) {
                try {
                    resumen[nombre] = await fase(cliente, inventario);
                } catch (error) {
                    const d = describir(error);
                    errores.push({ ...d, fase: nombre });
                    if (d.codigo === "ERROR_INTERNO") console.error("Sincronización PRISMA (" + nombre + "):", error.message);
                    if (d.estado === 401 || d.estado === 403 || d.red) break; // las demás fallarían igual
                }
            }
        } catch (error) {
            const d = describir(error);
            if (d.codigo === "ERROR_INTERNO") console.error("Sincronización PRISMA:", error.message);
            errores.push({ ...d, fase: "inventario" });
        }
        // Después de leer las ejecuciones (o aunque PRISMA no responda): los meses terminados guardan su resultado
        try {
            resumen.cierre = await cerrarMesesEjecuciones(pool, ahora());
        } catch (error) {
            errores.push({ ...describir(error), fase: "cierre" });
            console.error("Cierre mensual de ejecuciones:", error.message);
        }
        return { resumen, errores };
    }

    // Revisión ligera entre lecturas completas: compara el inventario con lo guardado, sin escribir nada.
    // Es nueva la que MIDAS no conoce, la que había salido o la que reingresó (otra fecha_entrada). No mira salidas.
    // La comparación se hace en PostgreSQL para no perder los microsegundos de fecha_entrada.
    let ultimoFalloDeteccion = null; // para no repetir el mismo aviso cada 10 minutos
    async function detectarNuevas() {
        try {
            const filas = [...(await leerInventario(crearCliente())).values()];
            const nuevas = await pool.query(
                `SELECT n.codigo FROM unnest($1::text[], $2::timestamptz[]) AS n (codigo, entrada)
                 LEFT JOIN public.prisma_iniciativa i ON i.codigo = n.codigo AND i.fuera_de_alcance_en IS NULL
                 WHERE i.codigo IS NULL OR i.fecha_entrada IS DISTINCT FROM n.entrada ORDER BY n.codigo`,
                [filas.map(f => f.codigo), filas.map(f => f.fecha_entrada ?? null)]);
            ultimoFalloDeteccion = null;
            return nuevas.rows.map(r => r.codigo);
        } catch (error) {
            // No cuenta como lectura fallida: no retrasa la lectura de las 24 h y se vuelve a intentar en la próxima revisión
            const d = describir(error);
            if (ultimoFalloDeteccion !== d.codigo) {
                ultimoFalloDeteccion = d.codigo;
                await registrarLog({
                    nivel: "error", origen: "prisma", accion: "detectar",
                    mensaje: "No se pudo revisar si hay iniciativas nuevas en PRISMA: " + d.codigo, detalle: d.mensaje
                });
            }
            return [];
        }
    }

    // Corre si toca (24 h desde el inicio del último éxito) o si PRISMA ya muestra una iniciativa nueva; tras un fallo
    // espera 1 h en ambos casos. Devuelve null si no había nada que hacer.
    async function revisar({ forzar = false } = {}) {
        const candado = await pool.connect();
        let roto = null;
        const alRomperse = error => { roto = error; };
        candado.on("error", alRomperse);
        let tomado = false;
        try {
            tomado = (await candado.query("SELECT pg_try_advisory_lock($1) AS ok", [CLAVE_BLOQUEO])).rows[0].ok;
            if (!tomado) return null;
            await prepararTablasPrisma(pool);
            let nuevas = [];
            if (!forzar) {
                const toca = await pool.query(
                    `SELECT COALESCE(MAX(inicio) FILTER (WHERE estado = 'exito' AND resumen ->> 'ambiente' IS NOT DISTINCT FROM $1) <= NOW() - INTERVAL '24 hours', true) AS diaria,
                        COALESCE((SELECT inicio <= NOW() - CASE WHEN error_codigo = 'ERROR_RED' THEN INTERVAL '5 minutes' ELSE INTERVAL '1 hour' END
                                  FROM public.prisma_sincronizacion
                                  WHERE estado <> 'exito' AND resumen ->> 'ambiente' IS NOT DISTINCT FROM $1
                                  ORDER BY inicio DESC LIMIT 1), true) AS sin_fallo_reciente
                     FROM public.prisma_sincronizacion`, [ambiente()]);
                // Tras un fallo se espera 1 hora; si fue de red (PRISMA apagado o reiniciándose), se reintenta en la siguiente revisión
                if (!toca.rows[0].sin_fallo_reciente) return null;
                if (!toca.rows[0].diaria) {
                    nuevas = await detectarNuevas();
                    if (!nuevas.length) {
                        // Sin lectura completa pendiente: solo se refrescan las ejecuciones del día en curso
                        try {
                            const cliente = crearCliente();
                            const dia = await sincronizarDiaEnCurso(cliente, await leerInventario(cliente));
                            alLeerDiaEnCurso(dia);
                        } catch (error) {
                            console.error("No se pudieron leer las ejecuciones del día en curso:", describir(error).codigo || error.message);
                        }
                        return null;
                    }
                }
            }
            // Con el candado tomado, una fila "en_curso" es de un proceso que murió
            await pool.query("UPDATE public.prisma_sincronizacion SET estado = 'interrumpida', fin = NOW() WHERE estado = 'en_curso'");
            const id = (await pool.query("INSERT INTO public.prisma_sincronizacion DEFAULT VALUES RETURNING id")).rows[0].id;

            const { resumen, errores } = await ejecutarFases();
            resumen.motivo = forzar ? "manual" : nuevas.length ? "iniciativa_nueva" : "diaria";
            if (nuevas.length) resumen.detectadas = nuevas;
            const estado = errores.length ? "error" : "exito";
            const mensaje = errores.map(e => e.fase + ": " + e.mensaje).join(" | ").slice(0, 500) || null;
            await pool.query(
                `UPDATE public.prisma_sincronizacion SET fin = NOW(), estado = $2, error_codigo = $3, error_mensaje = $4, resumen = $5
                 WHERE id = $1`, [id, estado, errores.length ? errores[0].codigo : null, mensaje, JSON.stringify(resumen)]);
            await registrarLog({
                nivel: errores.length ? "error" : "info", origen: "prisma", accion: "sincronizar",
                mensaje: errores.length ? "Sincronización con PRISMA con errores: " + errores[0].codigo : "Sincronización con PRISMA completada",
                detalle: (mensaje ? mensaje + " | " : "") + JSON.stringify(resumen)
            });
            const resultado = { id, estado, errores, resumen };
            alTerminar(resultado);
            return resultado;
        } finally {
            if (tomado && !roto) {
                await candado.query("SELECT pg_advisory_unlock($1)", [CLAVE_BLOQUEO]).catch(error => { roto = error; });
            }
            candado.removeListener("error", alRomperse);
            candado.release(roto || undefined);
        }
    }

    // Apagada salvo PRISMA_SYNC_HABILITADA=true
    function iniciar(env = process.env) {
        if (env.PRISMA_SYNC_HABILITADA !== "true") return false;
        const tick = () => revisar().catch(error => console.error("No se pudo revisar la sincronización con PRISMA:", error.message));
        tick();
        setInterval(tick, REVISAR_CADA_MS);
        return true;
    }

    return { revisar, iniciar };
}

module.exports = { crearSincronizacionPrisma, prepararTablasPrisma, cerrarMesesEjecuciones, diasRecuperables, diasEnCurso, diaPrisma, primerDiaMes };
