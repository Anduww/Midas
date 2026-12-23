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

// Minutos que tarda un caso a mano según PRISMA: el promedio; si no viene, el punto medio entre el mínimo y el máximo
function minutosManualPorCaso(parametros) {
    if (!parametros) return null;
    const promedio = numero(parametros.tiempo_manual_promedio), min = numero(parametros.tiempo_manual_min), max = numero(parametros.tiempo_manual_max);
    if (promedio !== null) return promedio;
    if (min !== null && max !== null) return (min + max) / 2;
    return min ?? max;
}

// "No aplica": PRISMA dice que el dato no corresponde (no es lo mismo que "falta"):
//  - sin multa (multa.aplica = false) no hay monto de multa; con multa sin informar (null) sí falta
//  - una confirmación con metodología EJECUCIONES no pide universo, elementos ni cobertura
const sinMulta = d => Boolean(d.multa) && d.multa.aplica === false;
const sinCobertura = d => Boolean(d.datos_reales) && d.datos_reales.metodologia === "EJECUCIONES";
const motivoSinMulta = "No aplica: la iniciativa no tiene multa";
const motivoSinCobertura = "No aplica: la confirmación usa la metodología EJECUCIONES, que no pide elementos";

// Nombres simples: la etiqueta es lo que ve quien arma la ecuación; el nombre técnico (api_*) es el que va en ella
const DEL_DETALLE = [
    ["api_hh_estimadas_mes", "Horas estimadas/mes", d => numero(d.hh_estimadas && d.hh_estimadas.valor)],
    ["api_volumen_mensual", "Casos/mes", d => numero(d.parametros && d.parametros.volumen_mensual)],
    ["api_tiempo_manual_min", "Tiempo manual mín.", d => numero(d.parametros && d.parametros.tiempo_manual_min)],
    ["api_tiempo_manual_promedio", "Tiempo manual prom.", d => numero(d.parametros && d.parametros.tiempo_manual_promedio)],
    ["api_tiempo_manual_max", "Tiempo manual máx.", d => numero(d.parametros && d.parametros.tiempo_manual_max)],
    ["api_minutos_caso_manual", "Tiempo 1 caso a mano (min)", d => minutosManualPorCaso(d.parametros)],
    ["api_porcentaje_automatizacion", "% automatizado", d => numero(d.parametros && d.parametros.porcentaje_automatizacion)],
    ["api_pct_n1", "% nivel 1", pctValidado("pct_n1"), motivoPct],
    ["api_pct_n2", "% nivel 2", pctValidado("pct_n2"), motivoPct],
    ["api_pct_n3", "% nivel 3", pctValidado("pct_n3"), motivoPct],
    ["api_parametros_version", "Versión parámetros", d => numero(d.parametros && d.parametros.version)],
    ["api_universo_elementos", "Elementos totales", d => numero(d.datos_reales && d.datos_reales.universo_elementos), null, sinCobertura, motivoSinCobertura],
    ["api_elementos_automatizados", "Elementos automatizados", d => numero(d.datos_reales && d.datos_reales.elementos_automatizados), null, sinCobertura, motivoSinCobertura],
    ["api_cobertura_pct", "% cobertura", d => numero(d.datos_reales && d.datos_reales.cobertura_pct), null, sinCobertura, motivoSinCobertura],
    ["api_cobertura_elementos_total", "Elementos revisados", d => contarCobertura(d)],
    ["api_cobertura_elementos_automatizados", "Revisados automatizados", d => contarCobertura(d, "AUTOMATIZADO")],
    ["api_cobertura_elementos_no_cubiertos", "Revisados sin cubrir", d => contarCobertura(d, "NO_CUBIERTO")],
    ["api_multa_aplica", "Tiene multa", d => d.multa && typeof d.multa.aplica === "boolean" ? Number(d.multa.aplica) : null],
    ["api_multa_monto", "Multa evitada", d => numero(d.multa && d.multa.monto), null, sinMulta, motivoSinMulta]
];
const DE_EJECUCIONES = [
    ["api_ejecuciones_total", "Ejecuciones"],
    ["api_ejecuciones_exitosas", "Exitosas"],
    ["api_ejecuciones_fallidas", "Fallidas"],
    ["api_ejecuciones_otras", "Otras"],
    ["api_ejecuciones_parciales", "Parciales"],
    ["api_ejecuciones_canceladas", "Canceladas"],
    ["api_ejecuciones_timeout", "Tiempo agotado"],
    ["api_ejecuciones_cantidad", "Casos procesados"],
    ["api_ejecuciones_duracion_total_seg", "Tiempo total (seg)"],
    ["api_ejecuciones_duracion_promedio_seg", "Tiempo prom. (seg)"]
];
// Suma de las mediciones validadas: [nombre, etiqueta, campo de la medición]
const DE_MEDICIONES = [
    ["api_hh_reales", "Horas reales", "hh"],
    ["api_hh_estimadas_referencia", "Horas estimadas medidas", "referencia"],
    ["api_medicion_ejecuciones_exitosas", "Exitosas medidas", "exitosas"],
    ["api_medicion_ejecuciones_fallidas", "Fallidas medidas", "fallidas"]
];
const PERIODOS_MEDIDOS = ["api_mediciones_periodos", "Períodos medidos"];

// Cálculo de las ejecuciones exitosas del período, igual que en "Detalle por ejecución" (la planilla):
//   tiempo ahorrado = casos resueltos × tiempo de 1 caso a mano − lo que tardaron las ejecuciones.
// Una métrica "horas ahorradas × costo de la hora hombre" da el mismo ahorro que suman las ejecuciones.
const DE_PLANILLA = [
    ["api_casos_resueltos", "Casos resueltos"],
    ["api_minutos_ejecucion", "Tiempo de ejecución (min)"],
    ["api_minutos_ahorrados", "Tiempo ahorrado (min)"],
    ["api_horas_ahorradas", "Horas ahorradas"]
];

// Grupo de cada variable, para ordenarlas en el editor de métricas
const GRUPO = new Map([
    ...DEL_DETALLE.map(v => [v[0], "proyecto"]),
    ...DE_MEDICIONES.map(v => [v[0], "mediciones"]),
    [PERIODOS_MEDIDOS[0], "mediciones"],
    ...DE_EJECUCIONES.map(v => [v[0], "ejecuciones"]),
    ...DE_PLANILLA.map(v => [v[0], "ejecuciones"])
]);
const grupoDe = nombre => GRUPO.get(nombre) || (nombre.startsWith("api_kpi_meta_") ? "kpi" : "proyecto");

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
        const etiqueta = "Meta " + kpis[0].nombre;
        return kpis.length > 1
            ? variable([nombre, etiqueta], null, "Hay varios KPI vigentes con ese nombre", kpis.length)
            : variable([nombre, etiqueta], numero(kpis[0].meta_valor), "El KPI no tiene meta numérica en PRISMA", 1);
    });
}

// Datos descriptivos MÁS IMPORTANTES del detalle de la iniciativa (GET /iniciativas/<código>), para el «Anexo de detalle»
// del editor de métricas. Son texto tal como los entrega PRISMA (no sirven en una ecuación); lo que viene vacío se omite.
const textoPrisma = v => v === null || v === undefined || v === "" ? null
    : Array.isArray(v) ? (v.length ? v.join(", ") : null) : String(v).replace(/_/g, " ");
const DATOS_ANEXO = [
    ["Estado", d => d.estado],
    ["Tipo", d => d.tipo],
    ["País", d => d.pais],
    ["Torre", d => d.torre],
    ["Categoría", d => d.categoria],
    ["Fecha de implementación", d => d.fecha_implementacion],
    ["Tecnologías", d => d.tecnologias],
    ["Metodología de medición", d => d.datos_reales && d.datos_reales.metodologia],
    ["Unidad de volumen", d => d.parametros && d.parametros.unidad_volumen],
    ["Origen del tiempo manual", d => d.parametros && d.parametros.tiempo_origen],
    ["Distribución por nivel", d => d.parametros && d.parametros.distribucion],
    ["Origen de las horas estimadas", d => d.hh_estimadas && d.hh_estimadas.origen]
];
function datosAnexo(detalle) {
    if (!detalle) return [];
    return DATOS_ANEXO.map(([etiqueta, leer]) => ({ etiqueta, valor: textoPrisma(leer(detalle)) })).filter(a => a.valor !== null);
}

function variable([nombre, etiqueta], valor, motivo, registros, noAplica = false) {
    const ok = valor !== null;
    return {
        nombre, etiqueta, grupo: grupoDe(nombre), fuente: FUENTE.clave, fuenteNombre: FUENTE.nombre, descripcion: null,
        disponible: ok, motivo: ok ? null : motivo, valor, registros, ...(noAplica && !ok ? { no_aplica: true } : {})
    };
}

function fuenteNoDisponible(motivo) {
    return {
        ...FUENTE, disponible: false, motivo,
        variables: [...DEL_DETALLE, MESES_OPERACION, ...DE_MEDICIONES, PERIODOS_MEDIDOS, ...DE_EJECUCIONES, ...DE_PLANILLA].map(v => variable(v, null, motivo, 0))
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

// Cuántos períodos validados hay (en el período consultado, si lo hay). Cero es un dato real: no hay mediciones.
function contarPeriodos(mediciones, periodo) {
    if (!periodo) return mediciones.length;
    const tocan = mediciones.filter(m => m.desde < periodo.finExclusivo && m.hasta >= periodo.inicio);
    return tocan.every(m => m.desde >= periodo.inicio && m.hasta < periodo.finExclusivo) ? tocan.length : null;
}

function calcularEjecuciones(fila, lotes, periodo, ahora, minutosCaso) {
    const faltan = motivo => [...DE_EJECUCIONES, ...DE_PLANILLA].map(v => variable(v, null, motivo, 0));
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
    const casos = n(f.cantidad_exitosas), minutosEjecucion = n(f.duracion_exitosas) === null ? null : n(f.duracion_exitosas) / 60;
    // Sin exitosas no hubo ahorro: cero. Con exitosas hace falta el tiempo manual y la cantidad de casos
    const sinExitosas = !f.exitosas;
    const ahorrados = sinExitosas ? 0 : minutosCaso === null || casos === null ? null : casos * minutosCaso - (minutosEjecucion || 0);
    const planilla = [sinExitosas ? 0 : casos, sinExitosas ? 0 : minutosEjecucion, ahorrados, ahorrados === null ? null : ahorrados / 60];
    const motivoPlanilla = minutosCaso === null && !sinExitosas ? "PRISMA no informa el tiempo manual por caso" : "Sin casos informados en las ejecuciones exitosas";
    return [
        ...DE_EJECUCIONES.map((v, i) => variable(v, valores[i], "Sin datos en las ejecuciones leídas", f.total)),
        ...DE_PLANILLA.map((v, i) => variable(v, planilla[i], motivoPlanilla, f.exitosas))
    ];
}

// Meses que lleva la iniciativa en operación, desde su fecha de implementación en PRISMA hasta hoy,
// o hasta el cierre del período consultado (nunca más allá de hoy). Antes de implementarse vale 0.
const MESES_OPERACION = ["api_meses_operacion", "Meses funcionando"];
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
                           SUM(cantidad_exitosas) AS cantidad_exitosas, SUM(duracion_exitosas) AS duracion_exitosas,
                           CASE WHEN SUM(total) > 0 THEN SUM(duracion) / SUM(total) END AS promedio
                    FROM (
                        SELECT upper(codigo) AS codigo, COUNT(*) AS total,
                               COUNT(*) FILTER (WHERE estatus = 'EXITOSA') AS exitosas,
                               COUNT(*) FILTER (WHERE estatus = 'FALLIDA') AS fallidas,
                               COUNT(*) FILTER (WHERE estatus = 'PARCIAL') AS parciales,
                               COUNT(*) FILTER (WHERE estatus = 'CANCELADA') AS canceladas,
                               COUNT(*) FILTER (WHERE estatus = 'TIMEOUT') AS agotadas,
                               SUM(cantidad) AS cantidad, SUM(tiempo_ejecucion) AS duracion,
                               SUM(cantidad) FILTER (WHERE estatus = 'EXITOSA') AS cantidad_exitosas,
                               SUM(tiempo_ejecucion) FILTER (WHERE estatus = 'EXITOSA') AS duracion_exitosas
                        FROM public.prisma_ejecucion WHERE upper(codigo) = ANY($1::text[]) ${enPeriodo} GROUP BY 1
                        UNION ALL
                        SELECT upper(codigo), total, exitosas, fallidas, parciales, canceladas, timeout, cantidad, duracion_total,
                               -- Cierres anteriores a guardar las exitosas: en proporción a las ejecuciones exitosas
                               COALESCE(cantidad_exitosas, CASE WHEN total > 0 THEN cantidad * exitosas / total END),
                               COALESCE(duracion_exitosas, CASE WHEN total > 0 THEN duracion_total * exitosas / total END)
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
            anexo: datosAnexo(detalle),
            variables: [
                ...DEL_DETALLE.map(v => {
                    if (!detalle) return variable(v, null, motivoBase, 0);
                    const valor = v[2](detalle);
                    const noAplica = valor === null && typeof v[4] === "function" && v[4](detalle);
                    return variable(v, valor, noAplica ? v[5] : v[3] ? v[3](detalle) : "No informado en PRISMA", 1, noAplica);
                }),
                ini.fuera
                    ? variable(MESES_OPERACION, null, motivoBase, 0)
                    : variable(MESES_OPERACION, mesesOperacion(ini.implementada, periodo, ahora), "Sin fecha de implementación en PRISMA", 1),
                ...variablesKpi(detalle),
                ...DE_MEDICIONES.map(v => {
                    const suma = sumarMediciones(mediciones, periodo, v[2]);
                    return variable(v, suma.valor, suma.motivo, suma.n);
                }),
                variable(PERIODOS_MEDIDOS, contarPeriodos(mediciones, periodo), "Hay mediciones que abarcan más que este período", mediciones.length),
                ...calcularEjecuciones(ejecuciones.get(codigo), marcas.get(codigo), periodo, ahora,
                    detalle ? minutosManualPorCaso(detalle.parametros) : null)
            ]
        }];
    }));
}

module.exports = { consultarFuenteApiPrisma, fuenteNoDisponible, minutosManualPorCaso };
