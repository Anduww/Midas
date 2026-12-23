// Los niveles de detalle ("capas") como una API de solo lectura.
// Cada nivel se consulta por separado y con la misma regla: las métricas se suman dentro de su grupo.
// Los datos suben por capas: ejecuciones -> iniciativas -> global.
//   Detalle global (3):        el total de cada grupo con todas las iniciativas.
//   Detalle anual (4):         la suma de los meses cerrados del año, por grupo (ver detalleAnual.js).
//   Detalle por iniciativa (2): cada iniciativa con sus métricas de nivel 2 y las de detalle global que le pertenecen.
//   Detalle por ejecución: siempre refleja las de nivel 2 y 3 de su iniciativa (el nivel de ejecución no se elige).
// Las funciones son puras: reciben las métricas ya calculadas (las del resumen) y no consultan la base.

const NIVELES = [
    {
        nivel: 3,
        clave: "global",
        nombre: "Detalle global",
        descripcion: "Consolida todas las iniciativas de automatización: el total de cada grupo.",
        ruta: "/api/capas/global"
    },
    {
        nivel: 2,
        clave: "iniciativa",
        nombre: "Detalle por iniciativa",
        descripcion: "Consolida cada iniciativa: sus métricas por iniciativa, como el ahorro mensual.",
        ruta: "/api/capas/iniciativa"
    },
    {
        nivel: 4,
        clave: "anual",
        nombre: "Detalle anual",
        descripcion: "Suma, por grupo, lo que generó cada mes cerrado del año (sale del Detalle global).",
        ruta: "/api/capas/anual"
    }
];

// Qué representa un grupo, según su nombre y descripción. El ahorro se expresa en dólares
const CATEGORIAS = [
    { clave: "horas", unidad: "h", patron: /\bhoras?\b|\btiempo ahorrado\b/ },
    { clave: "playbooks", unidad: null, patron: /\bplaybooks?\b/ },
    { clave: "ejecuciones", unidad: null, patron: /\bejecuciones?\b|\bruns?\b/ },
    { clave: "ahorro", unidad: "USD", patron: /\bahorro\b|\bsavings?\b/ }
];

// Cada texto se evalúa por separado y en orden: el primero que coincide manda (nombre antes que descripción)
function categoriaDe(...textos) {
    for (const texto of textos.filter(Boolean)) {
        const minusculas = String(texto).toLocaleLowerCase("es");
        const categoria = CATEGORIAS.find(c => c.patron.test(minusculas));
        if (categoria) return categoria;
    }
    return null;
}

function valorDe(metrica) {
    if (metrica.error || metrica.valor === null || metrica.valor === undefined) return null;
    const n = Number(metrica.valor);
    return Number.isFinite(n) ? n : null;
}

function redondear(n) {
    return n === null ? null : Math.round(n * 1e6) / 1e6;
}

// moneda = { codigo, tasa }: convierte solo lo que está en dólares
function enMoneda(valor, categoria, moneda) {
    if (valor === null || !categoria || categoria.clave !== "ahorro" || !moneda) return valor;
    return valor * moneda.tasa;
}

function unidad(categoria, moneda) {
    if (!categoria) return null;
    if (categoria.clave === "ahorro") return moneda ? moneda.codigo : "USD";
    return categoria.unidad;
}

function datosIniciativa(metrica) {
    const partes = String(metrica.proyecto_nombre || "").split("|").map(p => p.trim()).filter(Boolean);
    return {
        proyecto_id: metrica.proyecto_id,
        codigo: partes.length > 1 ? partes[0] : null,
        nombre: partes.length > 1 ? partes[1] : metrica.proyecto_nombre || null,
        pais: metrica.pais_nombre || null
    };
}

// Suma un conjunto de métricas: si alguna no tiene dato, el total no se informa (nunca se cuenta como cero)
function sumar(metricas) {
    const valores = metricas.map(valorDe);
    const sinDato = valores.filter(v => v === null).length;
    return {
        valor: sinDato ? null : redondear(valores.reduce((t, v) => t + v, 0)),
        metricas: metricas.length,
        sin_dato: sinDato
    };
}

function claveGrupo(metrica) {
    return metrica.grupo_global_id ? "g" + metrica.grupo_global_id : "m" + metrica.id;
}

function agrupar(metricas) {
    const grupos = new Map();
    metricas.forEach(metrica => {
        const clave = claveGrupo(metrica);
        if (!grupos.has(clave)) {
            grupos.set(clave, {
                id: metrica.grupo_global_id || null,
                nombre: metrica.grupo_global_nombre || metrica.nombre,
                descripcion: metrica.grupo_global_descripcion || metrica.descripcion || null,
                metricas: []
            });
        }
        grupos.get(clave).metricas.push(metrica);
    });
    return [...grupos.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

function capaGlobal(metricas, moneda = null) {
    const delNivel = metricas.filter(m => Number(m.capa) === 3 && m.tipo_resultado === "global");
    return {
        ...NIVELES[0],
        moneda: moneda ? moneda.codigo : "USD",
        grupos: agrupar(delNivel).map(grupo => {
            const categoria = categoriaDe(grupo.nombre, grupo.descripcion);
            const total = sumar(grupo.metricas);
            const porIniciativa = new Map();
            grupo.metricas.forEach(m => {
                const clave = String(m.proyecto_id);
                if (!porIniciativa.has(clave)) porIniciativa.set(clave, { ...datosIniciativa(m), metricas: [] });
                porIniciativa.get(clave).metricas.push(m);
            });
            return {
                id: grupo.id,
                nombre: grupo.nombre,
                descripcion: grupo.descripcion,
                categoria: categoria ? categoria.clave : null,
                unidad: unidad(categoria, moneda),
                valor: redondear(enMoneda(total.valor, categoria, moneda)),
                metricas: total.metricas,
                sin_dato: total.sin_dato,
                iniciativas: [...porIniciativa.values()].map(({ metricas: deLaIniciativa, ...iniciativa }) => {
                    const suma = sumar(deLaIniciativa);
                    return { ...iniciativa, valor: redondear(enMoneda(suma.valor, categoria, moneda)), sin_dato: suma.sin_dato };
                }).sort((a, b) => (b.valor ?? -Infinity) - (a.valor ?? -Infinity))
            };
        })
    };
}

function capaIniciativa(metricas, moneda = null, proyectoId = null) {
    // Las métricas de detalle global también se ven en su iniciativa (así lo dice el editor)
    const delNivel = metricas.filter(m => (Number(m.capa) === 2 || Number(m.capa) === 3) &&
        (proyectoId === null || String(m.proyecto_id) === String(proyectoId)));
    const porIniciativa = new Map();
    delNivel.forEach(m => {
        const clave = String(m.proyecto_id);
        if (!porIniciativa.has(clave)) porIniciativa.set(clave, { ...datosIniciativa(m), metricas: [] });
        porIniciativa.get(clave).metricas.push(m);
    });
    return {
        ...NIVELES[1],
        moneda: moneda ? moneda.codigo : "USD",
        iniciativas: [...porIniciativa.values()].map(({ metricas: deLaIniciativa, ...iniciativa }) => ({
            ...iniciativa,
            grupos: agrupar(deLaIniciativa).map(grupo => {
                const categoria = categoriaDe(grupo.nombre, grupo.descripcion);
                const suma = sumar(grupo.metricas);
                return {
                    id: grupo.id,
                    nombre: grupo.nombre,
                    categoria: categoria ? categoria.clave : null,
                    unidad: unidad(categoria, moneda),
                    nivel: 2,
                    valor: redondear(enMoneda(suma.valor, categoria, moneda)),
                    sin_dato: suma.sin_dato,
                    errores: grupo.metricas.filter(m => m.error).map(m => ({ metrica: m.nombre, motivo: m.error }))
                };
            })
        })).sort((a, b) => String(a.nombre || "").localeCompare(String(b.nombre || ""), "es"))
    };
}

// Ahorro mensual de cada iniciativa (nivel 2), en dólares: Map proyecto_id -> valor.
// Se toman sus métricas de ahorro con "mensual" en el nombre; si no hay, su única métrica de ahorro.
// Si alguna de esas métricas no tiene dato, la iniciativa queda sin valor (nunca se toma como cero).
// Métricas de nivel 2 de cada iniciativa que cumplen "filtro": Map String(proyecto_id) -> métricas
function porIniciativa(metricas, filtro) {
    const porProyecto = new Map();
    // Lo que se elige en un nivel se refleja en los de abajo: global -> iniciativa -> ejecución
    metricas.filter(m => (Number(m.capa) === 2 || Number(m.capa) === 3) && filtro(m)).forEach(m => {
        const clave = String(m.proyecto_id);
        if (!porProyecto.has(clave)) porProyecto.set(clave, []);
        porProyecto.get(clave).push(m);
    });
    return porProyecto;
}

const textoMetrica = m => m.nombre + " " + (m.grupo_global_nombre || "");
const categoriaMetrica = m => categoriaDe(m.grupo_global_nombre, m.nombre, m.grupo_global_descripcion, m.descripcion)?.clave;
const esMensual = m => /mensual|\bmes\b|month/i.test(textoMetrica(m));
const esPorCaso = m => /por caso|per case/i.test(textoMetrica(m));

// Valor mensual de una categoría por iniciativa: prefiere las métricas "mensuales"; si no hay, la única de la categoría
function mensualPorIniciativa(metricas, categoria) {
    const resultado = new Map();
    porIniciativa(metricas, m => categoriaMetrica(m) === categoria && !esPorCaso(m)).forEach((lista, clave) => {
        const mensuales = lista.filter(esMensual);
        const elegidas = mensuales.length ? mensuales : lista.length === 1 ? lista : [];
        if (elegidas.length) resultado.set(clave, sumar(elegidas).valor);
    });
    return resultado;
}

function ahorroMensualPorIniciativa(metricas) {
    return mensualPorIniciativa(metricas, "ahorro");
}

// Lo que vale cada iniciativa para repartir entre sus ejecuciones (Map String(proyecto_id) -> valores):
// el ahorro y las horas hombre del mes se reparten entre las exitosas; los minutos ahorrados por caso se multiplican por la cantidad.
function valoresPorIniciativa(metricas) {
    const ahorro = ahorroMensualPorIniciativa(metricas);
    const horas = mensualPorIniciativa(metricas, "horas");
    const minutos = new Map();
    porIniciativa(metricas, m => esPorCaso(m) && /minutos?|minutes?/i.test(textoMetrica(m)))
        .forEach((lista, clave) => minutos.set(clave, sumar(lista).valor));
    const claves = new Set([...ahorro.keys(), ...horas.keys(), ...minutos.keys()]);
    return new Map([...claves].map(clave => [clave, {
        ahorro_mensual: ahorro.get(clave) ?? null,
        horas_mensual: horas.get(clave) ?? null,
        minutos_por_caso: minutos.get(clave) ?? null
    }]));
}

module.exports = { NIVELES, categoriaDe, enMoneda, capaGlobal, capaIniciativa, ahorroMensualPorIniciativa, valoresPorIniciativa };
