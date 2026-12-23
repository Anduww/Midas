// Proyectos de MIDAS a partir de la API de PRISMA (tabla prisma_iniciativa).
// Con la sincronización habilitada solo se muestra lo que devuelve la API, aunque sean cero iniciativas: la copia local
// nunca la reemplaza. La copia se lista únicamente con la sincronización apagada y sin datos leídos de la API.

const { ambienteConfigurado } = require("./prismaApi");

const ESTADO_IMPLEMENTADO = "Implementado"; // exacto, como lo entrega PRISMA

// Código de una iniciativa: su columna o, en réplicas que no lo traen, el prefijo del nombre ("99-N1-ABC-CL | ...")
function codigoDeProyecto(codigo, nombre) {
    if (codigo && codigo.trim()) return codigo.trim().toUpperCase();
    const m = /^\s*(\d{2,}-[A-Z0-9]+-[A-Z0-9]+-[A-Z]{2})\s*(?:\||$)/i.exec(nombre || "");
    return m ? m[1].toUpperCase() : null;
}

// Map código -> id de la copia. Un código repetido en la copia se omite: no se adivina.
// Sin copia (tabla o esquema inexistente) devuelve vacío; un fallo de conexión sí se lanza.
async function idsDeLaCopia(prismaPool) {
    let filas;
    try {
        filas = (await prismaPool.query(
            "SELECT id, nombre, to_jsonb(i) ->> 'codigo_iniciativa' AS codigo FROM iniciativas i WHERE eliminado_en IS NULL")).rows;
    } catch (error) {
        if (error.code === "42P01" || error.code === "3F000") return new Map();
        throw error;
    }
    const ids = new Map(), repetidos = new Set();
    filas.forEach(f => {
        const codigo = codigoDeProyecto(f.codigo, f.nombre);
        if (!codigo) return;
        if (ids.has(codigo)) repetidos.add(codigo);
        ids.set(codigo, f.id);
    });
    repetidos.forEach(codigo => ids.delete(codigo));
    return ids;
}

async function apiEsLaFuente(pool, env = process.env) {
    if (env.PRISMA_SYNC_HABILITADA === "true") return true;
    return (await pool.query("SELECT EXISTS (SELECT 1 FROM public.prisma_iniciativa) AS hay")).rows[0].hay;
}

// Map proyecto_id -> código de PRISMA
async function codigosPorProyecto({ pool, prismaPool, env = process.env }) {
    if (await apiEsLaFuente(pool, env)) {
        const r = await pool.query("SELECT proyecto_id, upper(codigo) AS codigo FROM public.prisma_iniciativa");
        return new Map(r.rows.map(f => [f.proyecto_id, f.codigo]));
    }
    return new Map([...(await idsDeLaCopia(prismaPool))].map(([codigo, id]) => [id, codigo]));
}

const nombresPais = new Intl.DisplayNames(["es"], { type: "region" });
function nombrePais(codigo) {
    if (!codigo) return null;
    return /^[A-Z]{2}$/i.test(codigo) ? nombresPais.of(codigo.toUpperCase()) : codigo;
}

function crearProyectosPrisma({ pool, prismaPool, env = process.env }) {
    // Proyectos implementados y vigentes: { id, nombre, pais_nombre }
    async function implementados() {
        if (await apiEsLaFuente(pool, env)) {
            const r = await pool.query(
                `SELECT proyecto_id AS id, nombre, pais FROM public.prisma_iniciativa
                 WHERE fuera_de_alcance_en IS NULL AND estado = $1 ORDER BY nombre`, [ESTADO_IMPLEMENTADO]);
            return r.rows.map(f => ({ id: f.id, nombre: f.nombre, pais_nombre: nombrePais(f.pais) }));
        }
        return (await prismaPool.query(
            `SELECT i.id, i.nombre, p.nombre AS pais_nombre FROM iniciativas i LEFT JOIN pais p ON p.id = i.pais_id
             WHERE i.estado = 'Implementado' AND i.eliminado_en IS NULL ORDER BY i.nombre`)).rows;
    }

    async function nombre(id) {
        const proyecto = (await implementados()).find(p => p.id === id);
        return proyecto ? proyecto.nombre : null;
    }

    // Map id -> nombre del país, para cualquier estado (hay métricas de proyectos que ya no están implementados)
    async function paisesPorProyecto(ids) {
        if (await apiEsLaFuente(pool, env)) {
            const r = await pool.query(
                "SELECT proyecto_id AS id, pais FROM public.prisma_iniciativa WHERE proyecto_id = ANY($1::integer[])", [ids]);
            return new Map(r.rows.map(f => [f.id, nombrePais(f.pais)]));
        }
        const r = await prismaPool.query(
            `SELECT i.id, p.nombre AS pais_nombre FROM iniciativas i LEFT JOIN pais p ON p.id = i.pais_id
             WHERE i.id = ANY($1::integer[])`, [ids]);
        return new Map(r.rows.map(f => [f.id, f.pais_nombre]));
    }

    async function paises() {
        if (await apiEsLaFuente(pool, env)) {
            const r = await pool.query(
                `SELECT DISTINCT upper(trim(pais)) AS codigo FROM public.prisma_iniciativa
                 WHERE fuera_de_alcance_en IS NULL AND trim(pais) <> '' AND length(trim(pais)) <= 5`);
            return r.rows.map(f => ({ codigo: f.codigo, nombre: nombrePais(f.codigo) }))
                .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
        }
        return (await prismaPool.query("SELECT codigo, nombre FROM pais WHERE activo = true ORDER BY nombre")).rows;
    }

    // Las dos fuentes por separado: lo que devolvió la API en su última lectura exitosa y lo que hay en la copia local.
    // Un null significa "no se sabe" (nunca se leyó o no responde), no cero.
    // Solo cuentan las lecturas del ambiente configurado: un resultado de otra instancia no se le atribuye a esta.
    async function estado() {
        const ambiente = ambienteConfigurado(env);
        const [usaApi, ultimaExitosa, ultima] = await Promise.all([
            apiEsLaFuente(pool, env),
            pool.query("SELECT inicio, resumen FROM public.prisma_sincronizacion WHERE resumen ? 'inventario' AND resumen ->> 'ambiente' = $1 ORDER BY id DESC LIMIT 1", [ambiente]),
            pool.query("SELECT estado, error_codigo FROM public.prisma_sincronizacion WHERE estado <> 'en_curso' AND resumen ->> 'ambiente' = $1 ORDER BY id DESC LIMIT 1", [ambiente])
        ]);
        let copia = null;
        try {
            copia = (await prismaPool.query(
                "SELECT COUNT(*)::int AS n FROM iniciativas WHERE estado = 'Implementado' AND eliminado_en IS NULL")).rows[0].n;
        } catch (error) { /* la copia es opcional */ }
        const exitosa = ultimaExitosa.rows[0];
        return {
            fuente: usaApi ? "api" : "copia",
            api: {
                ambiente, habilitada: env.PRISMA_SYNC_HABILITADA === "true",
                visibles: exitosa ? exitosa.resumen.inventario.visibles : null,
                ultima_lectura: exitosa ? exitosa.inicio : null,
                ultimo_estado: ultima.rows[0] ? ultima.rows[0].estado : null,
                ultimo_error: ultima.rows[0] ? ultima.rows[0].error_codigo : null
            },
            copia: { implementadas: copia }
        };
    }

    return { estado, implementados, nombre, paisesPorProyecto, paises, usaApi: () => apiEsLaFuente(pool, env) };
}

// Serie mensual de HH reales de las mediciones vigentes. Una medición que abarca varios meses no se reparte
// y una que se cruza con otra del mismo proyecto no se suma dos veces: ambas se cuentan como omitidas.
// soloCodigos: subconsulta SQL con los códigos (en mayúsculas) que se cuentan; sin ella, todas las iniciativas
async function horasMensuales(pool, maxMeses = 36, soloCodigos = null) {
    const r = await pool.query(
        `SELECT codigo, periodo_desde::text AS desde, periodo_hasta::text AS hasta, hh_reales
         FROM public.prisma_medicion WHERE no_vigente_en IS NULL AND hh_reales IS NOT NULL
         ${soloCodigos ? "AND upper(codigo) IN " + soloCodigos : ""}
         ORDER BY codigo, periodo_desde, periodo_hasta`);
    const porMes = new Map();
    let omitidas = 0, codigo = null, tope = "";
    for (const m of r.rows) {
        if (m.codigo !== codigo) { codigo = m.codigo; tope = ""; }
        if (m.desde.slice(0, 7) !== m.hasta.slice(0, 7) || m.desde <= tope) { omitidas++; continue; }
        tope = m.hasta;
        const mes = m.desde.slice(0, 7);
        porMes.set(mes, (porMes.get(mes) || 0) + Number(m.hh_reales));
    }
    if (!porMes.size) {
        return { disponible: false, motivo: "Todavía no hay HH reales medidas leídas de la API de PRISMA.", meses: [], omitidas };
    }
    const claves = [...porMes.keys()].sort();
    const redondear = n => Math.round(n * 100) / 100;
    const serie = [];
    let acumulado = 0;
    let [anio, mes] = claves[0].split("-").map(Number);
    for (;;) {
        const clave = anio + "-" + String(mes).padStart(2, "0");
        const horas = redondear(porMes.get(clave) || 0);
        acumulado = redondear(acumulado + horas);
        serie.push({ anio, mes, horas, acumulado });
        if (clave >= claves.at(-1)) break;
        if (++mes > 12) { mes = 1; anio++; }
    }
    return { disponible: true, fuente_temporal: "vigencias", meses: serie.slice(-maxMeses), total_acumulado: acumulado, omitidas };
}

// Mediciones del año para los proyectos indicados: { registros_en_anio, registros_con_vigencia }
async function coberturaAnual({ pool, prismaPool }, proyectosIds, anio) {
    const codigos = await codigosPorProyecto({ pool, prismaPool });
    const r = await pool.query(
        `SELECT COUNT(*)::int AS n FROM public.prisma_medicion
         WHERE no_vigente_en IS NULL AND upper(codigo) = ANY($1::text[]) AND periodo_desde < $3::date AND periodo_hasta >= $2::date`,
        [proyectosIds.map(id => codigos.get(id)).filter(Boolean), anio + "-01-01", (anio + 1) + "-01-01"]);
    return { registros_en_anio: r.rows[0].n, registros_con_vigencia: r.rows[0].n };
}

module.exports = { crearProyectosPrisma, codigosPorProyecto, codigoDeProyecto, idsDeLaCopia, horasMensuales, coberturaAnual };
