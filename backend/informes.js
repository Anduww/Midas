// API de informes: todo lo necesario para que otro sistema (Power BI, Excel, un reporte) arme sus informes.
// Solo lectura, con el mismo token que el resto de MIDAS. Cada ruta responde en JSON o, con ?formato=csv,
// en un archivo CSV (UTF-8, separado por comas, decimales con punto).
// Los montos se calculan en dólares; con ?moneda=COP se convierten con el tipo de cambio guardado de ESE mes.

const express = require("express");
const { mesDe } = require("./tiposCambio");

const MES = /^(\d{4})-(0[1-9]|1[0-2])$/;
const CAMPOS_MONTO = new Set(["ahorro", "ahorro_mensual", "ahorro_ejecuciones", "ahorro_por_caso"]);

function errorDeUso(mensaje) {
    return Object.assign(new Error(mensaje), { estado: 400 });
}

// El mes en curso se cuenta en la misma zona que PRISMA y el resto de MIDAS
const mesActual = (ahora = new Date()) => mesDe(ahora).slice(0, 7);

// ?mes=AAAA-MM (por defecto, el mes en curso). Un mes futuro no tiene datos.
function leerMes(query, ahora) {
    const actual = mesActual(ahora);
    if (query.mes === undefined || query.mes === "") return actual;
    const mes = String(query.mes);
    if (!MES.test(mes)) throw errorDeUso("El mes debe tener el formato AAAA-MM, por ejemplo 2026-12.");
    if (mes > actual) throw errorDeUso("No se puede consultar un mes que todavía no llega.");
    return mes;
}

function leerAnio(query, ahora) {
    const actual = Number(mesActual(ahora).slice(0, 4));
    if (query.anio === undefined || query.anio === "") return actual;
    const anio = Number(query.anio);
    if (!Number.isInteger(anio) || anio < 2000 || anio > actual) throw errorDeUso("El año debe estar entre 2000 y " + actual + ".");
    return anio;
}

function leerMoneda(query) {
    const moneda = String(query.moneda || "USD").toUpperCase();
    if (!/^[A-Z]{3}$/.test(moneda)) throw errorDeUso("La moneda debe ser un código de 3 letras, por ejemplo COP.");
    return moneda;
}

// Convierte los montos de una fila (en dólares) a la moneda pedida
function convertir(fila, tasa) {
    if (tasa === 1) return fila;
    const copia = { ...fila };
    for (const campo of CAMPOS_MONTO) {
        if (typeof copia[campo] === "number") copia[campo] = copia[campo] * tasa;
    }
    return copia;
}

const sumar = (filas, campo) => filas.reduce((total, f) => typeof f[campo] === "number" ? (total ?? 0) + f[campo] : total, null);

// ---------- CSV ----------
function celdaCsv(valor) {
    if (valor === null || valor === undefined) return "";
    if (valor instanceof Date) return valor.toISOString();
    if (typeof valor === "number") return Number.isFinite(valor) ? String(Math.round(valor * 1e6) / 1e6) : "";
    const texto = String(valor);
    // Evita que Excel ejecute fórmulas escritas en un dato
    const seguro = /^[=+\-@\t\r]/.test(texto) ? "'" + texto : texto;
    return /[",\n\r]/.test(seguro) ? '"' + seguro.replace(/"/g, '""') + '"' : seguro;
}

function aCsv(columnas, filas) {
    const lineas = [columnas.join(",")];
    filas.forEach(f => lineas.push(columnas.map(c => celdaCsv(f[c])).join(",")));
    return "﻿" + lineas.join("\r\n") + "\r\n";
}

function responder(req, res, datos, csv) {
    res.set("Cache-Control", "private, max-age=0, must-revalidate");
    if (String(req.query.formato || "json").toLowerCase() !== "csv") return res.json(datos);
    const { nombre, columnas, filas } = csv(datos);
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="' + nombre + '.csv"');
    res.send(aCsv(columnas, filas));
}

const COLUMNAS_INICIATIVA = ["mes", "moneda", "codigo", "nombre", "pais", "implementada", "meses_en_operacion",
    "ahorro_mensual", "ahorro", "ahorro_ejecuciones", "horas_mensual", "horas", "minutos", "ejecuciones", "exitosas", "fallidas", "parciales",
    "canceladas", "timeout", "cantidad", "tasa_exito"];
const COLUMNAS_TOTALES = ["mes", "moneda", "tasa", "fuente_tasa", "cerrado", "dias_mes", "dias_contados", "iniciativas",
    "iniciativas_con_ejecuciones", "ahorro", "ahorro_ejecuciones", "horas", "minutos", "ejecuciones", "exitosas", "fallidas",
    "parciales", "canceladas", "timeout", "cantidad", "tasa_exito"];
const COLUMNAS_EJECUCION = ["mes", "moneda", "fecha_ejecucion", "fecha_recepcion", "codigo", "nombre", "pais", "estatus",
    "cantidad", "tiempo_ejecucion", "ahorro", "ahorro_por_caso", "horas", "minutos"];

// Meses AAAA-MM desde "desde" hasta "hasta", ambos incluidos
function mesesEntre(desde, hasta) {
    const meses = [];
    let [a, m] = desde.split("-").map(Number);
    const fin = hasta.split("-").map(Number);
    while (a < fin[0] || (a === fin[0] && m <= fin[1])) {
        meses.push(a + "-" + String(m).padStart(2, "0"));
        if (++m > 12) { m = 1; a++; }
    }
    return meses;
}
const MAXIMO_MESES_TODO = 60;
const TABLAS_TODO = ["iniciativas", "meses", "ejecuciones"];
const CAMPOS_TOTAL = ["ahorro", "ahorro_ejecuciones", "horas", "minutos", "ejecuciones", "exitosas", "fallidas", "parciales",
    "canceladas", "timeout", "cantidad"];

function crearInformes({ detalleEjecuciones, tasaDelMes, historialTiposCambio, ahora = () => new Date() }) {
    // Informe de un mes: lo que generó cada iniciativa (como el Detalle global) y lo que hicieron sus ejecuciones
    async function informeMensual(mes, monedaPedida) {
        const [datos, moneda] = await Promise.all([detalleEjecuciones({ mes, todas: false }), tasaDelMes(monedaPedida, mes)]);
        const ejecuciones = new Map(datos.por_iniciativa.map(f => [f.codigo, f]));
        const porIniciativa = datos.generado_por_iniciativa.map(g => {
            const e = ejecuciones.get(g.codigo) || {};
            return convertir({
                mes,
                moneda: moneda.moneda,
                ...g,
                fallidas: e.fallidas || 0,
                parciales: e.parciales || 0,
                canceladas: e.canceladas || 0,
                timeout: e.timeout || 0,
                ahorro_ejecuciones: typeof e.ahorro === "number" ? e.ahorro : g.ejecuciones ? null : 0,
                tasa_exito: g.ejecuciones ? g.exitosas / g.ejecuciones : null
            }, moneda.tasa);
        }).sort((a, b) => (b.ahorro ?? -1) - (a.ahorro ?? -1) || a.codigo.localeCompare(b.codigo));

        const t = datos.totales;
        const totales = {
            mes,
            moneda: moneda.moneda,
            tasa: moneda.tasa,
            fuente_tasa: moneda.fuente,
            mes_tasa: moneda.mes,
            cerrado: datos.cerrado,
            dias_mes: datos.dias_mes,
            dias_contados: datos.dias_transcurridos,
            iniciativas: porIniciativa.length,
            iniciativas_con_ejecuciones: porIniciativa.filter(f => f.ejecuciones > 0).length,
            ahorro: sumar(porIniciativa, "ahorro"),
            ahorro_ejecuciones: typeof t.ahorro === "number" ? t.ahorro * moneda.tasa : null,
            horas: sumar(porIniciativa, "horas"),
            minutos: t.minutos,
            ejecuciones: t.total,
            exitosas: t.exitosas,
            fallidas: t.fallidas,
            parciales: t.parciales,
            canceladas: t.canceladas,
            timeout: t.timeout,
            cantidad: t.cantidad,
            tasa_exito: t.total ? t.exitosas / t.total : null
        };
        return { mes, moneda, totales, por_iniciativa: porIniciativa };
    }

    function filasEjecucion(datos, mes, moneda) {
        return datos.ejecuciones.map(e => convertir({
            mes, moneda: moneda.moneda,
            fecha_ejecucion: e.fecha_ejecucion, fecha_recepcion: e.fecha_recepcion,
            codigo: e.codigo, nombre: e.nombre, pais: e.pais, estatus: e.estatus,
            cantidad: e.cantidad, tiempo_ejecucion: e.tiempo_ejecucion,
            ahorro: e.ahorro, ahorro_por_caso: e.ahorro_por_caso, horas: e.horas, minutos: e.minutos
        }, moneda.tasa));
    }

    // Todo de una vez, sin escribir fechas: desde el primer mes con datos hasta el mes en curso (se corre solo al cambiar de mes)
    async function informeTodo(monedaPedida, desdePedido) {
        const actual = mesActual(ahora());
        const delMes = await detalleEjecuciones({ mes: actual, todas: true });
        const conDatos = (delMes.meses || []).filter(m => m <= actual).sort();
        const desde = desdePedido || conDatos[0] || actual;
        const meses = mesesEntre(desde, actual);
        if (meses.length > MAXIMO_MESES_TODO) throw errorDeUso("Pide como máximo " + MAXIMO_MESES_TODO + " meses: usa ?desde=AAAA-MM.");
        const resultado = { meses: [], iniciativas: [], ejecuciones: [] };
        for (const mes of meses) {
            const informe = await informeMensual(mes, monedaPedida);
            resultado.meses.push(informe.totales);
            resultado.iniciativas.push(...informe.por_iniciativa);
            // El detalle de cada ejecución solo existe en los meses aún no cerrados
            if (!informe.totales.cerrado) {
                const [datos, moneda] = await Promise.all([
                    mes === actual ? delMes : detalleEjecuciones({ mes, todas: true }), tasaDelMes(monedaPedida, mes)]);
                resultado.ejecuciones.push(...filasEjecucion(datos, mes, moneda));
            }
        }
        const total = { desde, hasta: actual, moneda: monedaPedida };
        CAMPOS_TOTAL.forEach(campo => { total[campo] = sumar(resultado.meses, campo); });
        total.tasa_exito = total.ejecuciones ? total.exitosas / total.ejecuciones : null;
        return {
            generado_en: ahora().toISOString(), desde, hasta: actual, moneda: monedaPedida,
            nota: "Montos de cada mes convertidos con el tipo de cambio de ese mes. El mes en curso va hasta ayer y se completa solo.",
            total, ...resultado
        };
    }

    const router = express.Router();
    const ruta = manejador => async (req, res) => {
        try {
            await manejador(req, res);
        } catch (error) {
            if (error.estado) return res.status(error.estado).json({ mensaje: error.message });
            console.error("No se pudo generar el informe:", error);
            res.status(500).json({ mensaje: "No se pudo generar el informe" });
        }
    };

    // Índice: qué informes hay y cómo pedirlos
    router.get("/", (req, res) => res.json({
        descripcion: "Informes de MIDAS. Montos en dólares; ?moneda=XXX los convierte con el tipo de cambio de cada mes. " +
            "Agrega ?formato=csv para descargar el informe como archivo.",
        informes: [
            { ruta: "/api/informes/todo", parametros: "moneda, desde=AAAA-MM (opcional), formato, tabla=iniciativas|meses|ejecuciones (solo CSV)",
                uso: "Todo de una vez, sin fechas: cada mes desde el primero con datos hasta el mes en curso, cada iniciativa de cada mes y las ejecuciones con detalle." },
            { ruta: "/api/informes/mensual", parametros: "mes=AAAA-MM, moneda, formato", uso: "Totales del mes y detalle por iniciativa." },
            { ruta: "/api/informes/anual", parametros: "anio=AAAA, moneda, formato", uso: "Totales de cada mes del año y del año completo." },
            { ruta: "/api/informes/iniciativas", parametros: "mes=AAAA-MM, moneda, formato", uso: "Cada iniciativa: ahorro, horas, minutos y ejecuciones del mes." },
            { ruta: "/api/informes/ejecuciones", parametros: "mes=AAAA-MM, iniciativa, estatus, moneda, formato", uso: "Cada ejecución del mes con su ahorro, horas y minutos." },
            { ruta: "/api/informes/tipos-cambio", parametros: "anio=AAAA, formato", uso: "El tipo de cambio guardado en cada mes." }
        ]
    }));

    router.get("/todo", ruta(async (req, res) => {
        const desde = req.query.desde ? leerMes({ mes: req.query.desde }, ahora()) : null;
        const tabla = String(req.query.tabla || "iniciativas").toLowerCase();
        if (!TABLAS_TODO.includes(tabla)) throw errorDeUso("tabla debe ser " + TABLAS_TODO.join(", ") + ".");
        const informe = await informeTodo(leerMoneda(req.query), desde);
        responder(req, res, informe, d => ({
            nombre: "midas-todo-" + tabla + "-" + d.desde + "-a-" + d.hasta,
            columnas: tabla === "meses" ? COLUMNAS_TOTALES : tabla === "ejecuciones" ? COLUMNAS_EJECUCION : COLUMNAS_INICIATIVA,
            filas: tabla === "meses" ? [...d.meses, { ...d.total, mes: "Total" }] : d[tabla]
        }));
    }));

    router.get("/mensual", ruta(async (req, res) => {
        const informe = await informeMensual(leerMes(req.query, ahora()), leerMoneda(req.query));
        responder(req, res, informe, d => ({
            nombre: "midas-informe-mensual-" + d.mes,
            columnas: COLUMNAS_INICIATIVA,
            filas: [...d.por_iniciativa, { ...d.totales, codigo: "TOTAL", nombre: "Total del mes" }]
        }));
    }));

    router.get("/iniciativas", ruta(async (req, res) => {
        const informe = await informeMensual(leerMes(req.query, ahora()), leerMoneda(req.query));
        responder(req, res, { mes: informe.mes, moneda: informe.moneda, iniciativas: informe.por_iniciativa }, d => ({
            nombre: "midas-iniciativas-" + d.mes, columnas: COLUMNAS_INICIATIVA, filas: d.iniciativas
        }));
    }));

    // Un año: cada mes con su propio tipo de cambio, hasta el mes en curso
    router.get("/anual", ruta(async (req, res) => {
        const hoy = ahora();
        const anio = leerAnio(req.query, hoy);
        const moneda = leerMoneda(req.query);
        const ultimoMes = anio === Number(mesActual(hoy).slice(0, 4)) ? Number(mesActual(hoy).slice(5, 7)) : 12;
        const meses = [];
        for (let m = 1; m <= ultimoMes; m++) {
            meses.push((await informeMensual(anio + "-" + String(m).padStart(2, "0"), moneda)).totales);
        }
        const total = { mes: String(anio), moneda };
        ["ahorro", "ahorro_ejecuciones", "horas", "minutos", "ejecuciones", "exitosas", "fallidas", "parciales",
            "canceladas", "timeout", "cantidad"].forEach(campo => { total[campo] = sumar(meses, campo); });
        total.tasa_exito = total.ejecuciones ? total.exitosas / total.ejecuciones : null;
        responder(req, res, { anio, moneda, meses, total }, d => ({
            nombre: "midas-informe-anual-" + d.anio,
            columnas: COLUMNAS_TOTALES,
            filas: [...d.meses, { ...d.total, mes: "Total " + d.anio }]
        }));
    }));

    router.get("/ejecuciones", ruta(async (req, res) => {
        const mes = leerMes(req.query, ahora());
        const codigo = req.query.iniciativa ? String(req.query.iniciativa).slice(0, 40).toUpperCase() : null;
        const estatus = req.query.estatus ? String(req.query.estatus).toUpperCase() : null;
        const [datos, moneda] = await Promise.all([
            detalleEjecuciones({ mes, codigo, estatus, todas: true }),
            tasaDelMes(leerMoneda(req.query), mes)
        ]);
        const ejecuciones = filasEjecucion(datos, mes, moneda);
        responder(req, res, {
            mes, moneda, cerrado: datos.cerrado,
            // Un mes ya cerrado guarda solo su resultado por iniciativa: el detalle de cada ejecución ya no existe
            nota: datos.cerrado && !ejecuciones.length ? "El mes ya cerró: consulta /api/informes/mensual para su resultado." : undefined,
            total: ejecuciones.length,
            ejecuciones
        }, d => ({ nombre: "midas-ejecuciones-" + d.mes, columnas: COLUMNAS_EJECUCION, filas: d.ejecuciones }));
    }));

    router.get("/tipos-cambio", ruta(async (req, res) => {
        const anio = leerAnio(req.query, ahora());
        const meses = await historialTiposCambio(anio);
        responder(req, res, { anio, base: "USD", meses }, d => ({
            nombre: "midas-tipos-cambio-" + d.anio,
            columnas: ["mes", "moneda", "tasa", "fuente", "fecha_fuente", "guardado_en"],
            filas: d.meses.flatMap(m => m.detalle)
        }));
    }));

    return { router, informeMensual, informeTodo };
}

module.exports = { crearInformes, aCsv, celdaCsv, leerMes, convertir, mesesEntre };
