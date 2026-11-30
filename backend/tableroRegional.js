// Tablero regional: une lo leído de la API de PRISMA (HH, ejecuciones, país/cliente/servicio) con lo que PRISMA no
// entrega y se registra en MIDAS (valor hora, ahorro real, costos, ejecuciones asistidas). Montos en USD.
// El ahorro monetario y las HH (también valorizadas) NO se suman entre sí: falta confirmar si el ahorro ya incluye las HH.
// Lo que falta queda en null con su cobertura: nunca se convierte en cero.

// ambito: a qué se asocia el dato. validable: si admite "validado por" Finanzas u Operaciones.
const TIPOS = {
    VALOR_HORA: { etiqueta: "Valor de la hora hombre (USD)", ambito: "pais" },
    AHORRO_REAL: { etiqueta: "Ahorro real (USD)", ambito: "proyecto", validable: true },
    COSTO_IMPLEMENTACION: { etiqueta: "Costo de implementación (USD)", ambito: "proyecto" },
    COSTO_MANTENIMIENTO: { etiqueta: "Costo de mantenimiento del mes (USD)", ambito: "proyecto" },
    EJECUCIONES_ASISTIDAS: { etiqueta: "Ejecuciones asistidas manualmente en el mes", ambito: "proyecto", entero: true }
};
const VALIDADORES = ["FINANZAS", "OPERACIONES"];
const TOPE = 1e12;

async function prepararTablero(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS public.tablero_dato (
        id           SERIAL PRIMARY KEY,
        tipo         VARCHAR(30) NOT NULL,
        proyecto_id  INTEGER,
        pais_codigo  VARCHAR(5),
        mes          DATE NOT NULL,
        valor        NUMERIC(18,4) NOT NULL CHECK (valor >= 0),
        validado_por VARCHAR(15),
        nota         VARCHAR(300),
        creado_por   INTEGER,
        creado_en    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        anulado_por  INTEGER,
        anulado_en   TIMESTAMPTZ
    )`);
    // Un solo dato vigente por tipo, proyecto o país y mes: un ahorro validado por dos áreas no se suma dos veces
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS tablero_dato_vigente_uq ON public.tablero_dato
        (tipo, COALESCE(proyecto_id, 0), COALESCE(pais_codigo, ''), mes) WHERE anulado_en IS NULL`);
}

// Valida lo que envía el panel. Devuelve { error } o el dato listo para guardar.
function leerDato(body, { proyectos, paises }) {
    const tipo = Object.hasOwn(TIPOS, body.tipo) ? TIPOS[body.tipo] : null;
    if (!tipo) return { error: "Elige un tipo de dato válido" };
    const texto = String(body.valor ?? "").trim().replace(",", ".");
    const valor = Number(texto);
    if (!/^\d+(\.\d{1,4})?$/.test(texto) || valor >= TOPE) return { error: "El valor debe ser un número mayor o igual a cero, con máximo 4 decimales" };
    if (tipo.entero && !Number.isInteger(valor)) return { error: "La cantidad de ejecuciones debe ser un número entero" };
    if (body.tipo === "VALOR_HORA" && valor === 0) return { error: "El valor de la hora debe ser mayor que cero" };
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.mes ?? ""))) return { error: "Elige el mes" };

    const dato = { tipo: body.tipo, valor: texto, mes: body.mes + "-01", proyecto_id: null, pais_codigo: null, validado_por: null, nota: null };
    if (tipo.ambito === "pais") {
        dato.pais_codigo = String(body.pais_codigo || "").trim().toUpperCase();
        if (!paises.some(p => p.codigo === dato.pais_codigo)) return { error: "Elige un país de PRISMA" };
    } else {
        dato.proyecto_id = Number(body.proyecto_id);
        if (!proyectos.some(p => p.id === dato.proyecto_id)) return { error: "Elige un proyecto implementado" };
    }
    if (body.validado_por) {
        if (!tipo.validable || !VALIDADORES.includes(body.validado_por)) return { error: "La validación no es válida para este dato" };
        dato.validado_por = body.validado_por;
    }
    const nota = String(body.nota || "").trim();
    if (nota.length > 300) return { error: "La nota no puede superar 300 caracteres" };
    dato.nota = nota || null;
    return dato;
}

async function guardarDato(pool, d, usuarioId) {
    const r = await pool.query(
        `INSERT INTO public.tablero_dato (tipo, proyecto_id, pais_codigo, mes, valor, validado_por, nota, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [d.tipo, d.proyecto_id, d.pais_codigo, d.mes, d.valor, d.validado_por, d.nota, usuarioId]);
    return r.rows[0].id;
}

async function listarDatos(pool) {
    const r = await pool.query(
        `SELECT d.id, d.tipo, d.proyecto_id, d.pais_codigo, to_char(d.mes, 'YYYY-MM') AS mes, d.valor::float8 AS valor, d.validado_por,
                d.nota, d.creado_en, u.nombre AS creado_por
         FROM public.tablero_dato d LEFT JOIN public.usuarios u ON u.id = d.creado_por
         WHERE d.anulado_en IS NULL ORDER BY d.creado_en DESC, d.id DESC`);
    return r.rows;
}

// Nada se borra: un dato equivocado se anula y se registra de nuevo
async function anularDato(pool, id, usuarioId) {
    const r = await pool.query(
        "UPDATE public.tablero_dato SET anulado_en = NOW(), anulado_por = $2 WHERE id = $1 AND anulado_en IS NULL", [id, usuarioId]);
    return r.rowCount > 0;
}

const redondear = n => n === null ? null : Math.round(n * 100) / 100;
const limpio = t => typeof t === "string" && t.trim() ? t.trim() : null; // vacío es "Sin informar"; no se infiere
const sumar = (a, b) => b === null || b === undefined ? a : (a === null ? 0 : a) + b;

// Tarifa del país para un mes: la más reciente registrada hasta ese mes
function valorHora(tarifas, pais, mes) {
    const lista = tarifas.get(pais) || [];
    let elegida = null;
    for (const t of lista) if (t.mes <= mes) elegida = t.valor;
    return elegida;
}

const CAMPOS = ["hh_reales", "hh_valorizadas_usd", "ahorro_real_usd", "costo_implementacion_usd",
    "costo_mantenimiento_usd", "exitosas", "fallidas", "otras", "asistidas"];

function agrupar(proyectos, clave, etiqueta) {
    const grupos = new Map();
    for (const p of proyectos) {
        const k = p[clave] === null || p[clave] === undefined ? "" : String(p[clave]);
        if (!grupos.has(k)) {
            grupos.set(k, { nombre: k === "" ? "Sin informar" : p[etiqueta], proyectos: 0, ...Object.fromEntries(CAMPOS.map(c => [c, null])) });
        }
        const g = grupos.get(k);
        g.proyectos++;
        for (const c of CAMPOS) g[c] = sumar(g[c], p[c]);
    }
    const lista = [...grupos.values()];
    lista.forEach(g => { for (const c of CAMPOS) g[c] = redondear(g[c]); });
    // Orden inicial por HH medidas; el panel permite ordenar por ahorro. Nunca por una mezcla de ambos.
    return lista.sort((a, b) => (b.hh_reales ?? -1) - (a.hh_reales ?? -1) || a.nombre.localeCompare(b.nombre, "es"));
}

async function calcularTablero({ pool, proyectosPrisma }) {
    const usaApi = await proyectosPrisma.usaApi();
    const [base, meds, ejes, datos, sinc] = await Promise.all([
        usaApi
            ? pool.query(`SELECT proyecto_id AS id, codigo, nombre, pais, cliente, torre, detalle,
                                 (fuera_de_alcance_en IS NULL AND estado = 'Implementado') AS vigente FROM public.prisma_iniciativa`)
            : proyectosPrisma.implementados().then(l => ({ rows: l.map(p => ({ ...p, codigo: null, pais: null, cliente: null, torre: null, detalle: null, vigente: true })) })),
        pool.query(`SELECT codigo, periodo_desde::text AS desde, periodo_hasta::text AS hasta, hh_reales::float8 AS hh
                    FROM public.prisma_medicion WHERE no_vigente_en IS NULL AND hh_reales IS NOT NULL ORDER BY codigo, periodo_desde, periodo_hasta`),
        pool.query(`SELECT codigo, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE estatus = 'EXITOSA')::int AS exitosas,
                           COUNT(*) FILTER (WHERE estatus = 'FALLIDA')::int AS fallidas FROM public.prisma_ejecucion GROUP BY codigo`),
        listarDatos(pool),
        pool.query(`SELECT MAX(inicio) FILTER (WHERE estado = 'exito') AS ultima,
                           (SELECT MIN(dia)::text FROM public.prisma_ejecucion_lote WHERE estado = 'COMPLETO') AS ejecuciones_desde
                    FROM public.prisma_sincronizacion`)
    ]);
    const leidos = new Set((await pool.query("SELECT DISTINCT codigo FROM public.prisma_ejecucion_lote WHERE estado = 'COMPLETO'")).rows.map(r => r.codigo));
    const paisesPorId = await proyectosPrisma.paisesPorProyecto(base.rows.map(p => p.id));

    const tarifas = new Map();
    datos.filter(d => d.tipo === "VALOR_HORA").sort((a, b) => a.mes < b.mes ? -1 : 1)
        .forEach(d => tarifas.set(d.pais_codigo, [...(tarifas.get(d.pais_codigo) || []), d]));

    let omitidas = 0, hhSinTarifa = 0;
    const ahorro = { FINANZAS: null, OPERACIONES: null, SIN_VALIDAR: null };
    const estimadas = new Map();

    const proyectos = base.rows.map(p => {
        const f = { id: p.id, nombre: p.nombre, pais: p.pais ? p.pais.trim().toUpperCase() : null, cliente: limpio(p.cliente), servicio: limpio(p.torre), vigente: p.vigente,
            pais_nombre: paisesPorId.get(p.id) || p.pais, ...Object.fromEntries(CAMPOS.map(c => [c, null])) };
        let tope = "";
        for (const m of meds.rows) {
            if (!p.codigo || m.codigo !== p.codigo) continue;
            if (m.desde <= tope) { omitidas++; continue; } // períodos cruzados: no se suman dos veces
            tope = m.hasta;
            f.hh_reales = sumar(f.hh_reales, m.hh);
            const tarifa = valorHora(tarifas, f.pais, m.hasta.slice(0, 7));
            if (tarifa === null) hhSinTarifa += m.hh;
            else f.hh_valorizadas_usd = sumar(f.hh_valorizadas_usd, m.hh * tarifa);
        }
        const e = p.codigo ? ejes.rows.find(x => x.codigo === p.codigo) : null;
        if (e) Object.assign(f, { exitosas: e.exitosas, fallidas: e.fallidas, otras: e.total - e.exitosas - e.fallidas });
        else if (p.codigo && leidos.has(p.codigo)) Object.assign(f, { exitosas: 0, fallidas: 0, otras: 0 }); // se leyó y no hubo: cero real

        for (const d of datos) {
            if (d.proyecto_id !== p.id) continue;
            if (d.tipo === "AHORRO_REAL") {
                f.ahorro_real_usd = sumar(f.ahorro_real_usd, d.valor);
                const v = d.validado_por || "SIN_VALIDAR";
                ahorro[v] = sumar(ahorro[v], d.valor);
            }
            if (d.tipo === "COSTO_IMPLEMENTACION") f.costo_implementacion_usd = sumar(f.costo_implementacion_usd, d.valor);
            if (d.tipo === "COSTO_MANTENIMIENTO") f.costo_mantenimiento_usd = sumar(f.costo_mantenimiento_usd, d.valor);
            if (d.tipo === "EJECUCIONES_ASISTIDAS") f.asistidas = sumar(f.asistidas, d.valor);
        }

        // HH estimadas: solo de lo vigente, separadas por el estado de validación que informa PRISMA
        const est = p.vigente && p.detalle && p.detalle.hh_estimadas;
        if (est && typeof est.valor === "number") {
            const estado = est.validacion || "SIN_VALIDACION";
            const g = estimadas.get(estado) || { estado, proyectos: 0, hh_mes: 0 };
            g.proyectos++; g.hh_mes += est.valor;
            estimadas.set(estado, g);
        }
        for (const c of CAMPOS) f[c] = redondear(f[c]);
        return f;
    });

    const [total] = agrupar(proyectos.map(p => ({ ...p, todo: "x", todoNombre: "Total" })), "todo", "todoNombre");
    const vacio = Object.fromEntries(CAMPOS.map(c => [c, null]));
    const conCosto = proyectos.filter(p => p.costo_implementacion_usd !== null || p.costo_mantenimiento_usd !== null).length;
    return {
        fuente: usaApi ? "api" : "copia",
        origen: await proyectosPrisma.estado(),
        ultima_sincronizacion: sinc.rows[0].ultima,
        ejecuciones_desde: sinc.rows[0].ejecuciones_desde,
        total: total || { nombre: "Total", proyectos: 0, ...vacio },
        cobertura: {
            proyectos: proyectos.length,
            con_hh: proyectos.filter(p => p.hh_reales !== null).length,
            con_ahorro_real: proyectos.filter(p => p.ahorro_real_usd !== null).length,
            con_costo: conCosto,
            con_cliente: proyectos.filter(p => p.cliente !== null).length,
            con_servicio: proyectos.filter(p => p.servicio !== null).length,
            con_asistidas: proyectos.filter(p => p.asistidas !== null).length,
            hh_sin_tarifa: redondear(hhSinTarifa),
            mediciones_omitidas: omitidas
        },
        validacion: {
            ahorro_finanzas_usd: redondear(ahorro.FINANZAS),
            ahorro_operaciones_usd: redondear(ahorro.OPERACIONES),
            ahorro_sin_validar_usd: redondear(ahorro.SIN_VALIDAR),
            hh_medidas_validadas: total ? total.hh_reales : null,
            hh_estimadas_mes: [...estimadas.values()].map(g => ({ ...g, hh_mes: redondear(g.hh_mes) })).sort((a, b) => a.estado.localeCompare(b.estado))
        },
        por_pais: agrupar(proyectos, "pais_nombre", "pais_nombre"),
        por_cliente: agrupar(proyectos, "cliente", "cliente"),
        por_servicio: agrupar(proyectos, "servicio", "servicio"),
        por_automatizacion: agrupar(proyectos, "id", "nombre")
    };
}

module.exports = { TIPOS, VALIDADORES, prepararTablero, leerDato, guardarDato, listarDatos, anularDato, calcularTablero };
