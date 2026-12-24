// Prueba de conciliación: compara lo que la API de PRISMA entrega ahora con lo que MIDAS tiene guardado.
// Solo hace GET a PRISMA y SELECT en la base de MIDAS; no modifica nada. Se ejecuta donde estén las variables:
//   docker compose exec midas-web node verificarPrisma.js
// Termina con código 0 si todo cuadra y 1 si hay diferencias o no se pudo leer.
const { Pool } = require("pg");
const { crearClientePrisma, leerConfiguracion } = require("./prismaApi");
const { diaPrisma, primerDiaMes } = require("./prismaSync");
const { compararInventario, compararMediciones, compararEjecuciones, cuadra } = require("./verificacionPrisma");

const MESES_MEDICIONES_ATRAS = 3;
const FUENTE_EJEMPLO = "ejemplo_midas";
const MUESTRA = 5; // cuántas diferencias se detallan por bloque

function sumarDias(dia, n) {
    const f = new Date(dia + "T00:00:00Z");
    f.setUTCDate(f.getUTCDate() + n);
    return f.toISOString().slice(0, 10);
}

function informar(titulo, r) {
    const ok = cuadra(r);
    console.log((ok ? "  ✔ " : "  ✖ ") + titulo + ": PRISMA " + r.totalPrisma + " · MIDAS " + r.totalMidas + (ok ? " · cuadra" : ""));
    const detalle = (etiqueta, lista) => {
        if (!lista.length) return;
        console.log("      " + etiqueta + " (" + lista.length + "): " + lista.slice(0, MUESTRA).map(x => typeof x === "string" ? x : JSON.stringify(x)).join("; ") + (lista.length > MUESTRA ? "; …" : ""));
    };
    detalle("están en PRISMA y faltan en MIDAS", r.soloEnPrisma);
    detalle("están en MIDAS y no en PRISMA", r.soloEnMidas);
    detalle("con datos distintos", r.diferentes);
    return ok;
}

async function main() {
    const config = leerConfiguracion(process.env); // lanza si falta la URL o el token
    const api = crearClientePrisma();
    const pool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME, password: process.env.DB_PASSWORD, port: process.env.DB_PORT });
    const hoy = diaPrisma(new Date());
    const resultados = [];
    console.log("Conciliación PRISMA ↔ MIDAS · " + config.raiz + " · día de PRISMA " + hoy);

    try {
        const salud = await api.salud();
        console.log("  ✔ PRISMA responde: " + JSON.stringify(salud).slice(0, 80));

        // 1. Iniciativas
        const iniciativasApi = await api.iniciativas();
        const iniciativasBd = (await pool.query("SELECT * FROM public.prisma_iniciativa WHERE fuera_de_alcance_en IS NULL")).rows;
        resultados.push(informar("Iniciativas", compararInventario(iniciativasApi, iniciativasBd)));

        // 2. Mediciones (horas hombre reales) de la ventana que MIDAS guarda
        const desde = primerDiaMes(hoy, -MESES_MEDICIONES_ATRAS);
        const hasta = sumarDias(primerDiaMes(hoy, 1), -1);
        const medicionesApi = await api.mediciones({ desde, hasta });
        const medicionesBd = (await pool.query(
            `SELECT codigo, periodo_desde::text, periodo_hasta::text, estado_hh, hh_reales FROM public.prisma_medicion
             WHERE no_vigente_en IS NULL AND periodo_desde BETWEEN $1::date AND $2::date`, [desde, hasta])).rows;
        resultados.push(informar("Mediciones " + desde + " a " + hasta, compararMediciones(medicionesApi, medicionesBd)));

        // 3. Ejecuciones del mes en curso, día por día (el detalle de los meses cerrados ya se borró a propósito)
        const visibles = new Set(iniciativasBd.map(f => f.codigo));
        const ejecucionesApi = [], ejecucionesHoyApi = [];
        let depurados = 0;
        for (let dia = primerDiaMes(hoy, 0); dia <= hoy; dia = sumarDias(dia, 1)) {
            try {
                const filas = (await api.ejecuciones({ dia })).filter(f => visibles.has(f.codigo_iniciativa)).map(f => ({ ...f, dia }));
                (dia === hoy ? ejecucionesHoyApi : ejecucionesApi).push(...filas);
            } catch (error) {
                if (error.codigo !== "PERIODO_DEPURADO") throw error;
                depurados++;
            }
        }
        // Los datos de ejemplo de MIDAS (marcados con detalle.fuente = 'ejemplo_midas') no vienen de PRISMA: se apartan
        const todasBd = (await pool.query(
            `SELECT codigo, dia::text AS dia, estatus, cantidad, provisional, detalle->>'fuente' = $3 AS ejemplo
             FROM public.prisma_ejecucion WHERE dia >= $1::date AND dia <= $2::date`, [primerDiaMes(hoy, 0), hoy, FUENTE_EJEMPLO])).rows;
        const filasBd = todasBd.filter(f => !f.ejemplo);
        const ejemplos = todasBd.length - filasBd.length;
        const ejecucionesBd = filasBd.filter(f => f.dia !== hoy);
        resultados.push(informar("Ejecuciones del mes (días cerrados, hasta ayer)", compararEjecuciones(ejecucionesApi, ejecucionesBd)));
        if (depurados) console.log("      " + depurados + " día(s) que PRISMA ya depuró: no se pueden comparar");

        // Hoy: PRISMA sigue recibiendo ejecuciones, así que una diferencia es normal hasta la próxima lectura (informativo)
        const hoyBd = filasBd.filter(f => f.dia === hoy);
        const hoyResultado = compararEjecuciones(ejecucionesHoyApi, hoyBd);
        console.log("  ℹ Ejecuciones de hoy (provisionales, no cuentan para el resultado): PRISMA " + hoyResultado.totalPrisma + " · MIDAS " + hoyResultado.totalMidas);

        if (ejemplos) console.log("  ⚠ " + ejemplos + " ejecuciones del mes en MIDAS son datos de EJEMPLO (no vienen de PRISMA) y se excluyeron de la comparación");
    } finally {
        await pool.end();
    }

    const todoOk = resultados.every(Boolean);
    console.log(todoOk ? "\nRESULTADO: ✔ los datos de MIDAS coinciden con los de PRISMA" : "\nRESULTADO: ✖ hay diferencias entre MIDAS y PRISMA (ver arriba)");
    process.exit(todoOk ? 0 : 1);
}

main().catch(error => {
    // El mensaje de ErrorPrisma ya viene sin el token
    console.error("\nRESULTADO: ✖ no se pudo completar la prueba: " + (error.codigo ? error.codigo + " – " : "") + error.message);
    process.exit(1);
});
