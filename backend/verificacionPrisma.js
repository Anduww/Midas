// Comparación entre lo que entrega la API de PRISMA y lo que MIDAS guardó de ella (tablas prisma_*).
// Son funciones puras: reciben las dos listas ya leídas y devuelven las diferencias, sin tocar la red ni la base.
const TOLERANCIA = 0.0001;
const CAMPOS_INICIATIVA = ["nombre", "estado", "nivel", "pais", "torre", "cliente", "tipo", "categoria"];

const texto = valor => (valor === null || valor === undefined ? "" : String(valor).trim());
const numero = valor => (valor === null || valor === undefined || valor === "" ? 0 : Number(valor));

// Iniciativas: mismas que PRISMA entrega (por código) y con los mismos datos
function compararInventario(api, midas) {
    const deApi = new Map(api.map(f => [f.codigo, f]));
    const deMidas = new Map(midas.map(f => [f.codigo, f]));
    const diferentes = [];
    for (const [codigo, fa] of deApi) {
        const fm = deMidas.get(codigo);
        if (!fm) continue;
        for (const campo of CAMPOS_INICIATIVA) {
            if (texto(fa[campo]) !== texto(fm[campo])) diferentes.push({ codigo, campo, prisma: texto(fa[campo]), midas: texto(fm[campo]) });
        }
    }
    return {
        totalPrisma: deApi.size,
        totalMidas: deMidas.size,
        soloEnPrisma: [...deApi.keys()].filter(c => !deMidas.has(c)),
        soloEnMidas: [...deMidas.keys()].filter(c => !deApi.has(c)),
        diferentes
    };
}

// Mediciones (horas hombre reales) por iniciativa y período
function compararMediciones(api, midas) {
    const clave = (c, d, h) => [c, texto(d).slice(0, 10), texto(h).slice(0, 10)].join("|");
    const deApi = new Map(api.map(f => [clave(f.codigo_iniciativa, f.periodo_desde, f.periodo_hasta), f]));
    const deMidas = new Map(midas.map(f => [clave(f.codigo, f.periodo_desde, f.periodo_hasta), f]));
    const diferentes = [];
    for (const [k, fa] of deApi) {
        const fm = deMidas.get(k);
        if (!fm) continue;
        if (Math.abs(numero(fa.hh_reales) - numero(fm.hh_reales)) > TOLERANCIA) {
            diferentes.push({ clave: k, campo: "hh_reales", prisma: numero(fa.hh_reales), midas: numero(fm.hh_reales) });
        }
        if (texto(fa.estado_hh) !== texto(fm.estado_hh)) {
            diferentes.push({ clave: k, campo: "estado_hh", prisma: texto(fa.estado_hh), midas: texto(fm.estado_hh) });
        }
    }
    return {
        totalPrisma: deApi.size,
        totalMidas: deMidas.size,
        soloEnPrisma: [...deApi.keys()].filter(k => !deMidas.has(k)),
        soloEnMidas: [...deMidas.keys()].filter(k => !deApi.has(k)),
        diferentes
    };
}

// Ejecuciones: por iniciativa y día, cuántas hay, cuánto suman y cuántas hay de cada estatus.
// api: filas con { codigo_iniciativa, dia, estatus_ejecucion, cantidad }; midas: { codigo, dia, estatus, cantidad }
function resumirEjecuciones(filas, campoCodigo, campoEstatus) {
    const grupos = new Map();
    for (const f of filas) {
        const k = f[campoCodigo] + "|" + texto(f.dia).slice(0, 10);
        const g = grupos.get(k) || { filas: 0, cantidad: 0, estatus: {} };
        g.filas += 1;
        g.cantidad += numero(f.cantidad);
        const e = texto(f[campoEstatus]) || "sin_estatus";
        g.estatus[e] = (g.estatus[e] || 0) + 1;
        grupos.set(k, g);
    }
    return grupos;
}

function compararEjecuciones(api, midas) {
    const a = resumirEjecuciones(api, "codigo_iniciativa", "estatus_ejecucion");
    const m = resumirEjecuciones(midas, "codigo", "estatus");
    const diferentes = [];
    for (const [k, ga] of a) {
        const gm = m.get(k);
        if (!gm) continue;
        const mismos = ga.filas === gm.filas && Math.abs(ga.cantidad - gm.cantidad) <= TOLERANCIA
            && JSON.stringify(Object.entries(ga.estatus).sort()) === JSON.stringify(Object.entries(gm.estatus).sort());
        if (!mismos) diferentes.push({ clave: k, prisma: ga, midas: gm });
    }
    const suma = grupos => [...grupos.values()].reduce((t, g) => t + g.filas, 0);
    return {
        totalPrisma: suma(a),
        totalMidas: suma(m),
        soloEnPrisma: [...a.keys()].filter(k => !m.has(k)),
        soloEnMidas: [...m.keys()].filter(k => !a.has(k)),
        diferentes
    };
}

// Un bloque cuadra cuando no hay nada que falte, nada que sobre ni nada distinto
const cuadra = r => !r.soloEnPrisma.length && !r.soloEnMidas.length && !r.diferentes.length;

module.exports = { compararInventario, compararMediciones, compararEjecuciones, cuadra };
