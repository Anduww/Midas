// Elimina los datos de demostración de la base de MIDAS. No toca las capas ni la estructura de las tablas.
//   node limpiarDemo.js                          -> solo muestra qué se borraría (no cambia nada)
//   node limpiarDemo.js --confirmar              -> respalda y borra lo marcado como demo/ejemplo
//   node limpiarDemo.js --confirmar --pruebas    -> además borra las pruebas "easdas", "llll" y "21312"
// La métrica 29 "Beneficios hora hombre" NO se borra: se le quita su contenido de ejemplo y queda con las HH reales de PRISMA.
// El respaldo queda en ../respaldos y necesita pg_dump (PG_DUMP permite indicar su ruta).
require("dotenv").config({ quiet: true });
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { Client } = require("pg");

const e = process.env;
const confirmar = process.argv.includes("--confirmar");
const pruebas = process.argv.includes("--pruebas");

const METRICAS = `((nombre LIKE 'Ejemplo:%' AND descripcion LIKE 'Dato de ejemplo%')
    OR proyecto_nombre LIKE '[DEMO]%'${pruebas ? " OR (id = 28 AND nombre = 'easdas') OR (id = 30 AND nombre = 'llll')" : ""})`;
const VACIAR = "id = 29 AND nombre = 'Beneficios hora hombre' AND lower(ecuacion) LIKE 'ejemplo %'";
// Una variable de ejemplo solo se borra si ninguna métrica que se conserva la usa
const VARIABLES = `(((nombre LIKE 'Ejemplo %' AND id IN (3, 4, 5, 6))${pruebas ? " OR (id = 8 AND nombre = '21312')" : ""})
    AND NOT EXISTS (SELECT 1 FROM public.metrica m WHERE NOT (${VACIAR.replace(/\b(nombre|ecuacion|id)\b/g, "m.$1")}) AND NOT ${METRICAS.replace(/\b(nombre|descripcion|proyecto_nombre|id)\b/g, "m.$1")}
                    AND lower(v.nombre) = ANY (m.variables_usadas)))`;
const GRUPOS = `((nombre LIKE 'Ejemplo:%' OR nombre LIKE '%DEMO%'${pruebas ? " OR nombre IN ('llll', 'hola', 'adasdas')" : ""})
    AND NOT EXISTS (SELECT 1 FROM public.metrica m WHERE m.grupo_global_id = g.id
                    AND NOT ${METRICAS.replace(/\b(nombre|descripcion|proyecto_nombre|id)\b/g, "m.$1")}))`;

function respaldar() {
    const carpeta = path.join(__dirname, "..", "respaldos");
    fs.mkdirSync(carpeta, { recursive: true });
    const marca = new Date().toISOString().replace(/[:.]/g, "-");
    const programa = e.PG_DUMP || ["C:/Program Files/PostgreSQL/18/bin/pg_dump.exe"].find(fs.existsSync) || "pg_dump";
    const volcar = (nombre, opciones) => {
        const destino = path.join(carpeta, nombre + "_" + marca + ".sql");
        const r = spawnSync(programa, ["-h", e.DB_HOST, "-p", e.DB_PORT, "-U", e.DB_USER, "-d", e.DB_NAME, "-f", destino, ...opciones],
            { env: { ...e, PGPASSWORD: e.DB_PASSWORD }, encoding: "utf8" });
        if (r.status !== 0 || !fs.readFileSync(destino, "utf8").includes("PostgreSQL database dump complete")) {
            throw new Error("No se pudo crear el respaldo; no se borró nada. " + (r.error ? r.error.message : r.stderr || ""));
        }
        console.log("Respaldo: " + destino);
    };
    volcar("metricas_variables_grupos", ["--data-only", "--column-inserts", "-t", "public.metrica", "-t", "public.variables",
        "-t", "public.grupo_metrica_global"]);
    return volcar;
}

(async () => {
    const c = new Client({ user: e.DB_USER, host: e.DB_HOST, database: e.DB_NAME, password: e.DB_PASSWORD, port: e.DB_PORT });
    await c.connect();
    try {
        const listas = [];
        for (const [titulo, sql] of [
            ["Métricas", `SELECT id, nombre, proyecto_nombre FROM public.metrica WHERE ${METRICAS} ORDER BY id`],
            ["Variables", `SELECT id, nombre FROM public.variables v WHERE ${VARIABLES} ORDER BY id`],
            ["Grupos", `SELECT id, nombre FROM public.grupo_metrica_global g WHERE ${GRUPOS} ORDER BY id`]
        ]) {
            const filas = (await c.query(sql)).rows;
            listas.push(filas.map(f => f.id));
            console.log("\n" + titulo + " a borrar: " + filas.length);
            filas.forEach(f => console.log("  " + f.id + " | " + f.nombre + (f.proyecto_nombre ? " | " + f.proyecto_nombre : "")));
        }
        const vaciar = (await c.query(`SELECT id, nombre, ecuacion FROM public.metrica WHERE ${VACIAR}`)).rows;
        vaciar.forEach(f => console.log("\nSe conserva la métrica " + f.id + " (" + f.nombre + "), cambia su contenido:\n  " + f.ecuacion + "  ->  api_hh_reales"));
        const esquema = (await c.query("SELECT 1 FROM pg_namespace WHERE nspname = 'prisma_demo'")).rowCount > 0;
        console.log("\nEsquema prisma_demo: " + (esquema ? "se borra" : "no existe"));

        if (!confirmar) return console.log("\nNo se cambió nada. Para borrar: node limpiarDemo.js --confirmar");

        const volcar = respaldar();
        if (esquema) volcar("esquema_prisma_demo", ["-n", "prisma_demo"]);
        await c.query("BEGIN");
        // Misma métrica, misma capa, proyecto y estado: solo cambian la ecuación y lo que describe
        const r29 = await c.query(`UPDATE public.metrica SET ecuacion = 'api_hh_reales', variables_usadas = ARRAY['api_hh_reales'],
            metricas_usadas = ARRAY[]::text[], descripcion = 'HH reales medidas y validadas en PRISMA' WHERE ${VACIAR}`);
        if (r29.rowCount !== vaciar.length) throw new Error("Los datos cambiaron mientras se borraba (métrica 29)");
        for (const [i, tabla] of ["metrica", "variables", "grupo_metrica_global"].entries()) {
            const r = await c.query(`DELETE FROM public.${tabla} WHERE id = ANY($1::integer[])`, [listas[i]]);
            if (r.rowCount !== listas[i].length) throw new Error("Los datos cambiaron mientras se borraba (" + tabla + ")");
        }
        if (esquema) {
            for (const t of ["beneficios", "iniciativas", "pais"]) await c.query("DROP TABLE IF EXISTS prisma_demo." + t);
            await c.query("DROP SCHEMA prisma_demo RESTRICT"); // si hubiera algo más dentro, falla y no se borra nada
        }
        await c.query("COMMIT");
        console.log("\nListo.");
    } catch (error) {
        await c.query("ROLLBACK").catch(() => {});
        console.error("\nNo se borró nada: " + error.message);
        process.exitCode = 1;
    } finally {
        await c.end();
    }
})();
