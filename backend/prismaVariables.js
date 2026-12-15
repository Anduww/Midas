// Variables de métricas a partir de los datos de la API de PRISMA guardados en MIDAS (tablas prisma_*).
// Lo que falta queda en null con su motivo: nunca se convierte en cero.

const { diaPrisma } = require("./prismaSync");
const { codigosPorProyecto } = require("./prismaProyectos");

const FUENTE = {
    clave: "prisma_api",
    nombre: "API de PRISMA",
    descripcion: "Datos leídos de la API de PRISMA: parámetros vigentes, mediciones validadas y ejecuciones de días cerrados."
};

const numero = v => typeof v === "number" && Number.isFinite(v) ? v : null;
const pctValidado = campo => d => d.parametros && d.parametros.distribucion === "VALIDADA" ? numero(d.parametros[campo]) : null;
const motivoPct = d => d.parametros && d.parametros.distribucion === "PENDIENTE"
    ? "Distribución pendiente de validar en PRISMA" : "No informado en PRISMA";

// Sin checklist (lista vacía o ausente) no hay dato: no es lo mismo que cero elementos
function contarCobertura(d, estado = null) {
    if (!Array.isArray(d.cobertura) || !d.cobertura.length) return null;
    return estado ? d.cobertura.filter(e => e.cobertura === estado).length : d.cobertura.length;
}

const DEL_DETALLE = [
    ["api_hh_estimadas_mes", "HH estimadas por mes", d => numero(d.hh_estimadas && d.hh_estimadas.valor)],
    ["api_volumen_mensual", "Volumen mensual", d => numero(d.parametros && d.parametros.volumen_mensual)],
    ["api_tiempo_manual_min", "Tiempo manual mínimo", d => numero(d.parametros && d.parametros.tiempo_manual_min)],
    ["api_tiempo_manual_promedio", "Tiempo manual promedio", d => numero(d.parametros && d.parametros.tiempo_manual_promedio)],
    ["api_tiempo_manual_max", "Tiempo manual máximo", d => numero(d.parametros && d.parametros.tiempo_manual_max)],
    ["api_porcentaje_automatizacion", "Porcentaje de automatización", d => numero(d.parametros && d.parametros.porcentaje_automatizacion)],
    ["api_pct_n1", "Porcentaje N1 (validado)", pctValidado("pct_n1"), motivoPct],
    ["api_pct_n2", "Porcentaje N2 (validado)", pctValidado("pct_n2"), motivoPct],
    ["api_pct_n3", "Porcentaje N3 (validado)", pctValidado("pct_n3"), motivoPct],
    ["api_universo_elementos", "Universo de elementos", d => numero(d.datos_reales && d.datos_reales.universo_elementos)],
    ["api_elementos_automatizados", "Elementos automatizados", d => numero(d.datos_reales && d.datos_reales.elementos_automatizados)],
    ["api_cobertura_pct", "Cobertura (%)", d => numero(d.datos_reales && d.datos_reales.cobertura_pct)],
    ["api_cobertura_elementos_total", "Elementos del checklist de cobertura", d => contarCobertura(d)],
    ["api_cobertura_elementos_automatizados", "Elementos del checklist automatizados", d => contarCobertura(d, "AUTOMATIZADO")],
    ["api_cobertura_elementos_no_cubiertos", "Elementos del checklist sin cobertura", d => contarCobertura(d, "NO_CUBIERTO")],
    ["api_multa_monto", "Multa: exposición mitigada, en la unidad de PRISMA (puede ser UF; no es ahorro)", d => numero(d.multa && d.multa.monto)]
];
const DE_EJECUCIONES = [
    ["api_ejecuciones_total", "Ejecuciones leídas"],
    ["api_ejecuciones_exitosas", "Ejecuciones exitosas"],
    ["api_ejecuciones_fallidas", "Ejecuciones fallidas"],
    ["api_ejecuciones_otras", "Ejecuciones con otro estatus"],
    ["api_ejecuciones_parciales", "Ejecuciones parciales"],
    ["api_ejecuciones_canceladas", "Ejecuciones canceladas"],
    ["api_ejecuciones_timeout", "Ejecuciones con tiempo agotado"],
    ["api_ejecuciones_cantidad", "Unidades procesadas"],
    ["api_ejecuciones_duracion_total_seg", "Duración total (segundos)"],
    ["api_ejecuciones_duracion_promedio_seg", "Duración promedio (segundos)"]
];
// Suma de las mediciones validadas: [nombre, etiqueta, campo de la medición]
const DE_MEDICIONES = [
    ["api_hh_reales", "HH reales medidas (suma de períodos validados)", "hh"],
    ["api_hh_estimadas_referencia", "HH estimadas de referencia de los períodos medidos", "referencia"],
    ["api_medicion_ejecuciones_exitosas", "Ejecuciones exitosas en los períodos medidos", "exitosas"],
    ["api_medicion_ejecuciones_fallidas", "Ejecuciones fallidas en los períodos medidos", "fallidas"]
];

// Metas de los KPI vigentes: una variable por KPI ("api_kpi_meta_<nombre>"). Es la meta, no el resultado.
function variablesKpi(detalle) {
    const porNombre = new Map();
    (detalle && Array.isArray(detalle.kpi) ? detalle.kpi : []).forEach(k => {
        const base = String(k.nombre || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
            .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
        if (!base) return;
        const nombre = "api_kpi_meta_" + base;
        porNombre.set(nombre, [...(porNombre.get(nombre) || []), k]);
    });
    return [...porNombre].map(([nombre, kpis]) => {
        const etiqueta = "Meta KPI: " + kpis[0].nombre + (kpis[0].unidad ? " (" + kpis[0].unidad + ")" : "");
        return kpis.length > 1
            ? variable([nombre, etiqueta], null, "Hay varios KPI vigentes con ese nombre", kpis.length)
            : variable([nombre, etiqueta], numero(kpis[0].meta_valor), "El KPI no tiene meta numérica en PRISMA", 1);
    });
}

function variable([nombre, etiqueta], valor, motivo, registros) {
    const ok = valor !== null;
    return {
        nombre, etiqueta, fuente: FUENTE.clave, fuenteNombre: FUENTE.nombre, descripcion: null,
        disponible: ok, motivo: ok ? null : motivo, valor, registros
    };
}

function fuenteNoDisponible(motivo) {
    return {
        ...FUENTE, disponible: false, motivo,
        variables: [...DEL_DETALLE, ...DE_MEDICIONES, ...DE_EJECUCIONES].map(v => variable(v, null, motivo, 0))
    };
}

function sumarMediciones(mediciones, periodo, campo) {
    let usadas = mediciones;
    if (periodo) {
        const tocan = mediciones.filter(m => m.desde < periodo.finExclusivo && m.hasta >= periodo.inicio);
        usadas = tocan.filter(m => m.desde >= periodo.inicio && m.hasta < periodo.finExclusivo);
        if (usadas.length !== tocan.length) return { valor: null, motivo: "Hay mediciones que abarcan más que este período", n: tocan.length };
    }
    const medidas = usadas.filter(m => m[campo] !== null).sort((a, b) => a.desde < b.desde ? -1 : 1);
    if (!medidas.length) {
        return { valor: null, motivo: campo === "hh" ? "Sin mediciones validadas con HH" : "Sin mediciones validadas con este dato", n: usadas.length };
    }
    let tope = "";
    for (const m of medidas) {
        if (m.desde <= tope) return { valor: null, motivo: "Hay mediciones con períodos superpuestos", n: usadas.length };
        tope = m.hasta;
    }
    return { valor: medidas.reduce((t, m) => t + m[campo], 0), motivo: null, n: usadas.length };
}

function calcularEjecuciones(fila, lotes, periodo, ahora) {
    const faltan = motivo => DE_EJECUCIONES.map(v => variable(v, null, motivo, 0));
    if (!lotes || !lotes.completos) return faltan("Sin ejecuciones leídas de PRISMA");
    if (periodo) {
        // Los días aún no cerrados no existen para MIDAS; los demás deben estar todos leídos
        const hoy = diaPrisma(ahora);
        const fin = periodo.finExclusivo < hoy ? periodo.finExclusivo : hoy;
        const esperados = Math.round((Date.parse(fin) - Date.parse(periodo.inicio)) / 86400000);
        // Ayer puede no estar leído todavía: se tolera solo en el mes en curso
        const tolerancia = fin === hoy ? 1 : 0;
        if (lotes.completos < esperados - tolerancia) return faltan("Lectura incompleta de ejecuciones en este período");
    }
    const f = fila || { total: 0, exitosas: 0, fallidas: 0, parciales: 0, canceladas: 0, agotadas: 0, cantidad: null, duracion: null, promedio: null };
    const n = v => v === null || v === undefined ? null : Number(v);
    const valores = [f.total, f.exitosas, f.fallidas, f.total - f.exitosas - f.fallidas, f.parciales, f.canceladas,
        f.agotadas, n(f.cantidad), n(f.duracion), n(f.promedio)];
    return DE_EJECUCIONES.map((v, i) => variable(v, valores[i], "Sin datos en las ejecuciones leídas", f.total));
}

// Meses que lleva la iniciativa en operación, desde su fecha de implementación en PRISMA hasta hoy,
// o hasta el cierre del período consultado (nunca más allá de hoy). Antes de implementarse vale 0.
const MESES_OPERACION = ["api_meses_operacion", "Meses en operación (desde la implementación en PRISMA)"];
const DIAS_POR_MES = 365.25 / 12;

function mesesOperacion(implementada, periodo, ahora) {
    if (!implementada) return null;
    const hoy = Date.parse(diaPrisma(ahora));
    const fin = periodo ? Math.min(Date.parse(periodo.finExclusivo), hoy) : hoy;
    const meses = (fin - Date.parse(implementada)) / 86400000 / DIAS_POR_MES;
    return Math.max(0, Math.round(meses * 100) / 100);
}

// Map proyecto_id -> fuente lista para el catálogo de variables del panel
async function consultarFuenteApiPrisma({ pool, prismaPool, ids, periodo = null, ahora = new Date() }) {
    const codigos = await codigosPorProyecto({ pool, prismaPool });
    const buscados = [...new Set(ids.map(id => codigos.get(id)).filter(Boolean))];
    const p = periodo ? [buscados, periodo.inicio, periodo.finExclusivo] : [buscados];
    const enPeriodo = periodo ? "AND dia >= $2::date AND dia < $3::date" : "";

    const [inis, meds, ejes, lotes] = await Promise.all([
        pool.query(`SELECT upper(codigo) AS codigo, detalle, fuera_de_alcance_en IS NOT NULL AS fuera,
                           fecha_implementacion::text AS implementada
                    FROM public.prisma_iniciativa WHERE upper(codigo) = ANY($1::text[])`, [buscados]),
        pool.query(`SELECT upper(codigo) AS codigo, periodo_desde::text AS desde, periodo_hasta::text AS hasta, hh_reales, datos
                    FROM public.prisma_medicion WHERE no_vigente_en IS NULL AND upper(codigo) = ANY($1::text[])`, [buscados]),
        // Detalle del mes en curso + resultado guardado de los meses ya cerrados (su detalle ya no está)
        pool.query(`SELECT codigo, SUM(total)::int AS total, SUM(exitosas)::int AS exitosas, SUM(fallidas)::int AS fallidas,
                           SUM(parciales)::int AS parciales, SUM(canceladas)::int AS canceladas, SUM(agotadas)::int AS agotadas,
                           SUM(cantidad) AS cantidad, SUM(duracion) AS duracion,
                           CASE WHEN SUM(total) > 0 THEN SUM(duracion) / SUM(total) END AS promedio
                    FROM (
                        SELECT upper(codigo) AS codigo, COUNT(*) AS total,
                               COUNT(*) FILTER (WHERE estatus = 'EXITOSA') AS exitosas,
                               COUNT(*) FILTER (WHERE estatus = 'FALLIDA') AS fallidas,
                               COUNT(*) FILTER (WHERE estatus = 'PARCIAL') AS parciales,
                               COUNT(*) FILTER (WHERE estatus = 'CANCELADA') AS canceladas,
                               COUNT(*) FILTER (WHERE estatus = 'TIMEOUT') AS agotadas,
                               SUM(cantidad) AS cantidad, SUM(tiempo_ejecucion) AS duracion
                        FROM public.prisma_ejecucion WHERE upper(codigo) = ANY($1::text[]) ${enPeriodo} GROUP BY 1
                        UNION ALL
                        SELECT upper(codigo), total, exitosas, fallidas, parciales, canceladas, timeout, cantidad, duracion_total
                        FROM public.prisma_ejecucion_cierre WHERE upper(codigo) = ANY($1::text[]) ${enPeriodo.replace(/dia/g, "mes")}
                    ) x GROUP BY 1`, p),
        pool.query(`SELECT upper(codigo) AS codigo, COUNT(*) FILTER (WHERE estado = 'COMPLETO')::int AS completos
                    FROM public.prisma_ejecucion_lote WHERE upper(codigo) = ANY($1::text[]) ${enPeriodo} GROUP BY 1`, p)
    ]);
    const porCodigo = r => new Map(r.rows.map(f => [f.codigo, f]));
    const iniciativas = porCodigo(inis), ejecuciones = porCodigo(ejes), marcas = porCodigo(lotes);

    return new Map(ids.map(id => {
        const codigo = codigos.get(id);
        if (!codigo) return [id, fuenteNoDisponible("La API de PRISMA no devolvió este proyecto, o no tiene un código único para enlazarlo.")];
        const ini = iniciativas.get(codigo);
        if (!ini) return [id, fuenteNoDisponible("MIDAS aún no ha leído la iniciativa " + codigo + " de la API de PRISMA.")];

        const detalle = ini.fuera ? null : ini.detalle;
        const motivoBase = ini.fuera ? "La iniciativa salió del alcance de PRISMA" : "Detalle aún no leído de PRISMA";
        const mediciones = meds.rows.filter(m => m.codigo === codigo).map(m => ({
            desde: m.desde, hasta: m.hasta, hh: m.hh_reales === null ? null : Number(m.hh_reales),
            referencia: numero(m.datos.hh_estimadas_referencia),
            exitosas: numero(m.datos.ejecuciones_exitosas), fallidas: numero(m.datos.ejecuciones_fallidas)
        }));
        return [id, {
            ...FUENTE, disponible: true, motivo: null,
            variables: [
                ...DEL_DETALLE.map(v => detalle
                    ? variable(v, v[2](detalle), v[3] ? v[3](detalle) : "No informado en PRISMA", 1)
                    : variable(v, null, motivoBase, 0)),
                ini.fuera
                    ? variable(MESES_OPERACION, null, motivoBase, 0)
                    : variable(MESES_OPERACION, mesesOperacion(ini.implementada, periodo, ahora), "Sin fecha de implementación en PRISMA", 1),
                ...variablesKpi(detalle),
                ...DE_MEDICIONES.map(v => {
                    const suma = sumarMediciones(mediciones, periodo, v[2]);
                    return variable(v, suma.valor, suma.motivo, suma.n);
                }),
                ...calcularEjecuciones(ejecuciones.get(codigo), marcas.get(codigo), periodo, ahora)
            ]
        }];
    }));
}

module.exports = { consultarFuenteApiPrisma, fuenteNoDisponible };
