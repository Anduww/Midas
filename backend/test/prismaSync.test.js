// Cliente de PRISMA simulado + PostgreSQL DESECHABLE. Sin MIDAS_TEST_DB_URL estas pruebas se omiten.
// Nunca usa el .env: la base se crea y vacía aquí, y su nombre debe terminar en "_prueba".
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const { ErrorPrisma } = require("../prismaApi");
const { crearSincronizacionPrisma, prepararTablasPrisma, diasRecuperables, diasEnCurso } = require("../prismaSync");
const { consultarFuenteApiPrisma } = require("../prismaVariables");
const { crearProyectosPrisma, codigoDeProyecto, idsDeLaCopia, horasMensuales, coberturaAnual } = require("../prismaProyectos");

// El .env de quien ejecuta no debe influir en las pruebas
for (const v of ["PRISMA_SYNC_HABILITADA", "PRISMA_API_BASE_URL", "PRISMA_API_TOKEN"]) delete process.env[v];
const URL_BD = process.env.MIDAS_TEST_DB_URL;
const opciones = { skip: URL_BD ? false : "define MIDAS_TEST_DB_URL" };
if (URL_BD && !new URL(URL_BD).pathname.endsWith("_prueba")) throw new Error("La base de pruebas debe terminar en _prueba");

const AHORA = new Date("2026-11-04T15:00:00Z"); // cerrados: 01-10 a 03-11
const ini = (codigo, extra = {}) => ({
    codigo, nombre: codigo + " | X", estado: "Implementado", nivel: "N1", pais: "CL", torre: "WIN", cliente: null, tipo: null,
    categoria: null, fecha_implementacion: null, fecha_entrada: "2026-10-02T10:00:00.000000+00:00",
    ultima_modificacion: "2026-10-03T00:00:00.000000+00:00", ...extra
});
const A = "01-N1-WIN-CL", B = "02-N1-WIN-CL";
const eje = (codigo, dia, extra = {}) => ({
    codigo_iniciativa: codigo, fecha_ejecucion: dia + "T12:00:00+00:00", fecha_recepcion: dia + "T12:05:00+00:00",
    tiempo_ejecucion: 10, estatus_ejecucion: "EXITOSA", cantidad: 3, detalle: { s: 1 }, ...extra
});
const med = (codigo, d, h, hh) => ({ codigo_iniciativa: codigo, periodo_desde: d, periodo_hasta: h, estado_hh: hh === null ? "NO_MEDIDO" : "MEDIDO", hh_reales: hh });
const detalle = (codigo, extra = {}) => ({
    ...ini(codigo), hh_estimadas: { estado_dato: "INFORMADO", valor: 12.5 },
    parametros: { distribucion: "PENDIENTE", volumen_mensual: 100, pct_n1: 40, porcentaje_automatizacion: null },
    datos_reales: { cobertura_pct: 80 }, multa: { aplica: false, monto: null }, ...extra
});

let pool;
test.before(async () => { if (URL_BD) { pool = new Pool({ connectionString: URL_BD }); await prepararTablasPrisma(pool); } });
test.after(async () => { if (pool) await pool.end(); });
test.beforeEach(async () => {
    if (!pool) return;
    await pool.query("TRUNCATE prisma_iniciativa, prisma_medicion, prisma_ejecucion, prisma_ejecucion_lote, prisma_sincronizacion");
    await pool.query("DROP TABLE IF EXISTS iniciativas; CREATE TABLE iniciativas (id int, nombre text, eliminado_en timestamp, estado text DEFAULT 'Implementado', pais_id int); " +
        "DROP TABLE IF EXISTS pais; CREATE TABLE pais (id int, codigo text, nombre text, activo boolean)");
});

// PRISMA en memoria: los datos se pueden cambiar entre corridas
function escenario() {
    const p = { inventario: [ini(A), ini(B)], ejecuciones: [], mediciones: [], salidas: [], llamadas: [] };
    const anotar = (n, v) => { p.llamadas.push(n); if (p.falla && p.falla[n]) throw p.falla[n]; return v; };
    const cliente = {
        iniciativas: async () => anotar("iniciativas", p.alLeer ? p.alLeer(p.inventario) : p.inventario),
        entradas: async desde => { p.desdeEntradas = desde; return anotar("entradas", p.entradas || []); },
        salidas: async () => anotar("salidas", p.salidas),
        detalle: async c => anotar("detalle", p.detalle ? p.detalle(c) : detalle(c, { ultima_modificacion: p.inventario.find(i => i.codigo === c).ultima_modificacion })),
        mediciones: async () => anotar("mediciones", p.mediciones),
        ejecuciones: async ({ dia, iniciativa }) => anotar("ejecuciones", p.ejecuciones.filter(e =>
            e.fecha_recepcion.startsWith(dia) && (!iniciativa || e.codigo_iniciativa === iniciativa) &&
            p.inventario.some(i => i.codigo === e.codigo_iniciativa)))
    };
    p.logs = [];
    p.ambiente = "http://a.invalid";
    const sync = crearSincronizacionPrisma({ pool, crearCliente: () => cliente, ambiente: () => p.ambiente, idsExistentes: () => idsDeLaCopia(pool), registrarLog: async l => p.logs.push(l), ahora: () => AHORA });
    p.correr = () => sync.revisar({ forzar: true });
    p.sync = sync;
    return p;
}
const uno = async (sql, v) => (await pool.query(sql, v)).rows[0];
const contar = async (t, donde = "true") => (await uno(`SELECT COUNT(*)::int AS n FROM ${t} WHERE ${donde}`)).n;

test("días recuperables: mes anterior completo, días cerrados en Santiago y margen", () => {
    const d = diasRecuperables(AHORA);
    assert.equal(d[0], "2026-10-01");
    assert.equal(d.at(-1), "2026-11-03");
    assert.equal(diasRecuperables(new Date("2026-11-04T03:30:00Z")).at(-1), "2026-11-02"); // 00:30 del 04 en Santiago: aún no
    assert.equal(diasRecuperables(new Date("2026-11-04T04:30:00Z")).at(-1), "2026-11-03");
});

test("días en curso: los que siguen al último día cerrado, hasta hoy", () => {
    assert.deepEqual(diasEnCurso(new Date("2026-11-04T15:00:00Z")), ["2026-11-04"]);
    assert.deepEqual(diasEnCurso(new Date("2026-11-04T03:30:00Z")), ["2026-11-03", "2026-11-04"]); // dentro del margen
    // Lo cerrado y lo en curso no se solapan ni dejan huecos
    const ahora = new Date("2026-11-04T03:30:00Z");
    assert.equal(diasRecuperables(ahora).at(-1), "2026-11-02");
});

test("código de proyecto: columna o prefijo del nombre", () => {
    assert.equal(codigoDeProyecto("99-n1-abc-cl", "x"), "99-N1-ABC-CL");
    assert.equal(codigoDeProyecto(null, "99-N1-ABC-CL | Informes | RPT"), "99-N1-ABC-CL");
    assert.equal(codigoDeProyecto(null, "[DEMO] Algo"), null);
});

test("repetir la sincronización no duplica y conserva ejecuciones idénticas legítimas", opciones, async () => {
    const p = escenario();
    p.ejecuciones = [eje(A, "2026-10-10"), eje(A, "2026-10-10"), eje(B, "2026-11-03"), eje(A, "2026-11-04")];
    p.mediciones = [med(A, "2026-10-01", "2026-10-31", 11.5)];
    assert.equal((await p.correr()).estado, "exito");
    assert.equal(await contar("prisma_ejecucion"), 3); // las dos idénticas sí; la de hoy (día abierto) no
    const antes = p.llamadas.length;
    assert.equal((await p.correr()).estado, "exito");
    assert.equal(await contar("prisma_ejecucion"), 3);
    assert.equal(await contar("prisma_medicion"), 1);
    const segunda = p.llamadas.slice(antes);
    assert.ok(!segunda.includes("ejecuciones") && !segunda.includes("detalle")); // nada cambió: no se relee
});

test("ningún fallo del inventario marca salidas", opciones, async () => {
    const p = escenario();
    await p.correr();
    for (const e of [new ErrorPrisma("NO_AUTENTICADO", "x", { estado: 401 }), new ErrorPrisma("TIPO_NO_PERMITIDO", "x", { estado: 403 }),
        new ErrorPrisma("CURSOR_INVALIDO", "x", { estado: 400 }), new ErrorPrisma("ERROR_RED", "x", { reintentable: true })]) {
        p.falla = { iniciativas: e };
        const r = await p.correr();
        assert.equal(r.estado, "error");
        assert.equal((await uno("SELECT error_codigo FROM prisma_sincronizacion WHERE id = $1", [r.id])).error_codigo, e.codigo);
    }
    p.falla = null;
    p.inventario = [];
    assert.equal((await p.correr()).errores[0].codigo, "INVENTARIO_VACIO");
    assert.equal(await contar("prisma_iniciativa", "fuera_de_alcance_en IS NULL"), 2);
    assert.equal(p.logs.at(-1).nivel, "error");
});

test("una ausencia se marca sin borrar historial; BAJA solo si /salidas lo dice; puede volver", opciones, async () => {
    const p = escenario();
    p.ejecuciones = [eje(A, "2026-10-10"), eje(B, "2026-10-10")];
    p.mediciones = [med(B, "2026-10-01", "2026-10-31", 5)];
    await p.correr();
    const todas = p.inventario;
    p.inventario = [ini(A)];
    p.mediciones = [];
    p.salidas = [{ codigo: B, fecha: "2026-11-04T10:00:00+00:00", motivo: "OTRO" }];
    await p.correr();
    assert.equal((await uno("SELECT motivo_salida FROM prisma_iniciativa WHERE codigo = $1", [B])).motivo_salida, "NO_VISIBLE");
    assert.equal(await contar("prisma_ejecucion"), 2);
    assert.equal(await contar("prisma_medicion", "no_vigente_en IS NULL"), 1); // oculta por la salida, no retirada
    p.inventario = todas;
    await p.correr();
    assert.equal(await contar("prisma_iniciativa", "fuera_de_alcance_en IS NULL"), 2);
    p.inventario = [ini(A)];
    p.salidas = [{ codigo: B, fecha: "2026-11-04T10:00:00+00:00", motivo: "BAJA" }];
    await p.correr();
    const b = await uno("SELECT motivo_salida, fuera_de_alcance_en FROM prisma_iniciativa WHERE codigo = $1", [B]);
    assert.equal(b.motivo_salida, "BAJA");
    assert.equal(b.fuera_de_alcance_en.toISOString(), "2026-11-04T10:00:00.000Z");
});

test("una iniciativa que entra después recupera sus días retenidos sin duplicar los demás", opciones, async () => {
    const p = escenario();
    p.inventario = [ini(A)];
    p.ejecuciones = [eje(A, "2026-10-10"), eje(B, "2026-10-10")];
    await p.correr();
    assert.equal(await contar("prisma_ejecucion"), 1);
    p.inventario = [ini(A), ini(B)];
    await p.correr();
    assert.equal(await contar("prisma_ejecucion"), 2);
});

test("si la iniciativa se oculta o reingresa durante la lectura, el día no se da por leído", opciones, async () => {
    const p = escenario();
    let n = 0;
    p.alLeer = inv => ++n === 2 ? inv.map(i => i.codigo === B ? { ...i, fecha_entrada: "2026-11-04T14:00:00.000000+00:00" } : i) : inv;
    await p.correr();
    assert.equal(await contar("prisma_ejecucion_lote", `codigo = '${B}' AND dia = '2026-10-01'`), 0);
    assert.equal(await contar("prisma_ejecucion_lote", `codigo = '${A}' AND dia = '2026-10-01'`), 1);
    p.alLeer = null;
    await p.correr();
    assert.equal(await contar("prisma_ejecucion_lote", `codigo = '${B}'`), 34);
});

test("un fallo a mitad de las ejecuciones se recupera sin duplicar ni perder", opciones, async () => {
    const p = escenario();
    p.ejecuciones = [eje(A, "2026-10-01"), eje(A, "2026-11-03")];
    let n = 0;
    p.alLeer = inv => { if (++n === 5) throw new ErrorPrisma("ERROR_RED", "x", { reintentable: true }); return inv; };
    assert.equal((await p.correr()).estado, "error");
    assert.equal(await contar("prisma_ejecucion"), 1);
    p.alLeer = null;
    assert.equal((await p.correr()).estado, "exito");
    assert.equal(await contar("prisma_ejecucion"), 2);
});

test("PERIODO_DEPURADO queda como hueco y no bloquea las otras fases", opciones, async () => {
    const p = escenario();
    p.falla = { ejecuciones: new ErrorPrisma("PERIODO_DEPURADO", "x", { estado: 400 }) };
    p.mediciones = [med(A, "2026-10-01", "2026-10-31", 1)];
    assert.equal((await p.correr()).estado, "exito");
    assert.equal(await contar("prisma_ejecucion_lote", "estado = 'COMPLETO'"), 0);
    assert.equal(await contar("prisma_medicion"), 1);
});

test("mediciones: una versión nueva reemplaza sin borrar y una retirada deja de ser vigente", opciones, async () => {
    const p = escenario();
    p.mediciones = [med(A, "2026-10-01", "2026-10-31", 10)];
    await p.correr();
    p.mediciones = [med(A, "2026-10-01", "2026-10-31", 12)];
    await p.correr();
    assert.equal(await contar("prisma_medicion"), 2);
    assert.equal(Number((await uno("SELECT hh_reales FROM prisma_medicion WHERE no_vigente_en IS NULL")).hh_reales), 12);
    p.mediciones = [];
    await p.correr();
    assert.equal(await contar("prisma_medicion", "no_vigente_en IS NULL"), 0);
    assert.equal(await contar("prisma_medicion"), 2);
});

test("detalle: se relee si cambió ultima_modificacion o si lleva 7 días, y un 404 no desactiva", opciones, async () => {
    const p = escenario();
    await p.correr();
    const pedidos = [];
    p.detalle = c => { pedidos.push(c); return detalle(c, { ultima_modificacion: p.inventario.find(i => i.codigo === c).ultima_modificacion }); };
    p.inventario = [ini(A, { ultima_modificacion: "2026-11-01T00:00:00.000000+00:00" }), ini(B)];
    await p.correr();
    assert.deepEqual(pedidos, [A]);
    await pool.query("UPDATE prisma_iniciativa SET detalle_leido_en = NOW() - INTERVAL '8 days' WHERE codigo = $1", [B]);
    await p.correr();
    assert.deepEqual(pedidos, [A, B]);
    await pool.query("UPDATE prisma_iniciativa SET detalle_modificacion = NULL");
    p.llamadas = [];
    p.falla = { detalle: new ErrorPrisma("INICIATIVA_NO_ENCONTRADA", "x", { estado: 404 }) };
    const r = await p.correr();
    assert.equal(r.resumen.detalles.no_encontrados, 2);
    assert.equal(p.llamadas.filter(l => l === "detalle").length, 2);
    assert.equal(await contar("prisma_iniciativa", "fuera_de_alcance_en IS NULL AND detalle IS NOT NULL"), 2);
});

test("cambiar de ambiente vuelve a leer sin esperar 24 horas", opciones, async () => {
    const p = escenario();
    assert.equal((await p.sync.revisar()).estado, "exito");
    assert.equal(await p.sync.revisar(), null);
    p.ambiente = "http://b.invalid";
    assert.equal((await p.sync.revisar()).resumen.ambiente, "http://b.invalid");
    assert.equal(await p.sync.revisar(), null);
});

test("24 horas: no corre antes, reintenta a la hora tras un fallo y no se solapa", opciones, async () => {
    const p = escenario();
    assert.equal((await p.sync.revisar()).estado, "exito");
    assert.equal(await p.sync.revisar(), null);
    await pool.query("UPDATE prisma_sincronizacion SET inicio = NOW() - INTERVAL '25 hours'");
    p.falla = { iniciativas: new ErrorPrisma("NO_AUTENTICADO", "x", { estado: 401 }) };
    assert.equal((await p.sync.revisar()).estado, "error");
    assert.equal(await p.sync.revisar(), null);
    p.falla = null;
    await pool.query("UPDATE prisma_sincronizacion SET inicio = inicio - INTERVAL '61 minutes'");
    const [a, b] = await Promise.all([p.sync.revisar(), escenario().sync.revisar()]);
    assert.equal([a, b].filter(Boolean).length, 1);
});

test("una iniciativa nueva se lee sin esperar 24 horas; sin novedades solo se consulta el inventario", opciones, async () => {
    const p = escenario();
    p.detalle = c => detalle(c);
    p.inventario = []; // PRISMA empieza sin visibles
    assert.equal((await p.sync.revisar()).resumen.motivo, "diaria");
    p.llamadas = [];
    assert.equal(await p.sync.revisar(), null);
    assert.deepEqual(p.llamadas, ["iniciativas"]);

    p.inventario = [ini(A, { fecha_entrada: "2026-11-04T14:00:00.069289+00:00" })];
    const r = await p.sync.revisar();
    assert.deepEqual([r.estado, r.resumen.motivo, r.resumen.detectadas], ["exito", "iniciativa_nueva", [A]]);
    assert.equal(await contar("prisma_iniciativa", "detalle IS NOT NULL"), 1);
    p.llamadas = [];
    assert.equal(await p.sync.revisar(), null); // ya conocida: no se repite
    assert.deepEqual(p.llamadas, ["iniciativas"]);

    p.inventario = [...p.inventario, ini(B)];
    assert.deepEqual((await p.sync.revisar()).resumen.detectadas, [B]);
    p.inventario = [p.inventario[0]]; // una salida espera la lectura diaria
    assert.equal(await p.sync.revisar(), null);
    assert.equal(await contar("prisma_iniciativa", "fuera_de_alcance_en IS NULL"), 2);
    await pool.query("UPDATE prisma_sincronizacion SET inicio = NOW() - INTERVAL '25 hours'");
    assert.equal((await p.sync.revisar()).resumen.motivo, "diaria");
    p.inventario = [p.inventario[0], ini(B)]; // vuelve la que había salido
    assert.deepEqual((await p.sync.revisar()).resumen.detectadas, [B]);
    p.inventario = [p.inventario[0], ini(B, { fecha_entrada: "2026-11-04T14:30:00.000000+00:00" })]; // reingreso sin salida vista
    assert.deepEqual((await p.sync.revisar()).resumen.detectadas, [B]);
});

test("un fallo al detectar se avisa una vez, no retrasa la lectura diaria y se recupera solo", opciones, async () => {
    const p = escenario();
    await p.sync.revisar();
    const logs = p.logs.length;
    p.falla = { iniciativas: new ErrorPrisma("ERROR_RED", "x", { reintentable: true }) };
    assert.equal(await p.sync.revisar(), null);
    assert.equal(await p.sync.revisar(), null);
    assert.equal(p.logs.length, logs + 1);
    assert.equal(await contar("prisma_sincronizacion", "estado <> 'exito'"), 0);
    p.falla = null;
    p.inventario = [...p.inventario, ini("03-N1-WIN-CL")];
    assert.equal((await p.sync.revisar()).resumen.motivo, "iniciativa_nueva");
});

test("si la lectura por una iniciativa nueva falla, espera 1 hora", opciones, async () => {
    const p = escenario();
    await p.sync.revisar();
    p.inventario = [...p.inventario, ini("03-N1-WIN-CL")];
    p.falla = { mediciones: new ErrorPrisma("ERROR_RED", "x", { reintentable: true }) };
    assert.equal((await p.sync.revisar()).estado, "error");
    p.llamadas = [];
    assert.equal(await p.sync.revisar(), null);
    assert.deepEqual(p.llamadas, []);
});

test("un proceso que murió queda como interrumpida", opciones, async () => {
    await pool.query("INSERT INTO prisma_sincronizacion DEFAULT VALUES");
    await escenario().correr();
    assert.equal(await contar("prisma_sincronizacion", "estado = 'interrumpida'"), 1);
});

test("la configuración incompleta se registra y la tarea está apagada por defecto", opciones, async () => {
    const sync = crearSincronizacionPrisma({ pool, crearCliente: () => require("../prismaApi").crearClientePrisma({ env: {} }) });
    assert.equal((await sync.revisar({ forzar: true })).errores[0].codigo, "CONFIGURACION_INCOMPLETA");
    assert.equal(sync.iniciar({}), false);
});

async function variables(id, periodo) {
    const f = (await consultarFuenteApiPrisma({ pool, prismaPool: pool, ids: [id], periodo, ahora: AHORA })).get(id);
    return { ...f, v: Object.fromEntries(f.variables.map(x => [x.nombre, x])) };
}

test("variables: valores, faltantes en null, ceros reales y períodos", opciones, async () => {
    await pool.query(`INSERT INTO iniciativas VALUES (1, '${A} | Uno'), (2, '${B} | Dos'), (3, 'Sin código'), (4, '09-N1-X-CL | a'), (5, '09-N1-X-CL | b')`);
    const p = escenario();
    p.ejecuciones = [eje(A, "2026-10-10"), eje(A, "2026-10-11", { estatus_ejecucion: "FALLIDA", cantidad: null })];
    p.mediciones = [med(A, "2026-10-01", "2026-10-31", 11.5), med(A, "2026-09-01", "2026-09-30", 8), med(B, "2026-10-01", "2026-10-31", null)];
    await p.correr();

    const a = await variables(1);
    assert.equal(a.v.api_hh_estimadas_mes.valor, 12.5);
    assert.equal(a.v.api_hh_reales.valor, 19.5);
    assert.deepEqual([a.v.api_ejecuciones_total.valor, a.v.api_ejecuciones_exitosas.valor, a.v.api_ejecuciones_fallidas.valor, a.v.api_ejecuciones_cantidad.valor], [2, 1, 1, 3]);
    assert.equal(a.v.api_porcentaje_automatizacion.valor, null);
    assert.equal(a.v.api_pct_n1.valor, null); // distribución pendiente: no se valoriza
    assert.match(a.v.api_pct_n1.motivo, /pendiente/);

    const b = await variables(2);
    assert.equal(b.v.api_hh_reales.valor, null);        // NO_MEDIDO no es cero
    assert.equal(b.v.api_ejecuciones_total.valor, 0);   // se leyó todo y no hubo: cero real
    assert.equal(b.v.api_ejecuciones_cantidad.valor, null);

    const oct = await variables(1, { inicio: "2026-10-01", finExclusivo: "2026-11-01" });
    assert.equal(oct.v.api_hh_reales.valor, 11.5);
    assert.equal(oct.v.api_ejecuciones_total.valor, 2);
    const ago = await variables(1, { inicio: "2026-08-01", finExclusivo: "2026-09-01" });
    assert.equal(ago.v.api_ejecuciones_total.valor, null);

    for (const id of [3, 4, 99]) assert.equal((await variables(id)).disponible, false); // sin código, código repetido, inexistente
});

test("variables: lectura incompleta o mediciones superpuestas dan null, no un parcial", opciones, async () => {
    await pool.query(`INSERT INTO iniciativas VALUES (1, '${A} | Uno')`);
    const p = escenario();
    p.mediciones = [med(A, "2026-10-01", "2026-10-31", 10), med(A, "2026-10-15", "2026-11-14", 5)];
    await p.correr();
    await pool.query("DELETE FROM prisma_ejecucion_lote WHERE dia = '2026-10-05'");
    const oct = await variables(1, { inicio: "2026-10-01", finExclusivo: "2026-11-01" });
    assert.equal(oct.v.api_ejecuciones_total.valor, null);
    assert.equal(oct.v.api_hh_reales.valor, null);
    assert.equal((await variables(1)).v.api_hh_reales.valor, null);
});

test("variables: fuera de alcance conserva el historial pero no los parámetros", opciones, async () => {
    await pool.query(`INSERT INTO iniciativas VALUES (2, '${B} | Dos')`);
    const p = escenario();
    p.mediciones = [med(B, "2026-10-01", "2026-10-31", 7)];
    await p.correr();
    p.inventario = [ini(A)];
    await p.correr();
    const b = await variables(2);
    assert.equal(b.v.api_hh_reales.valor, 7);
    assert.equal(b.v.api_hh_estimadas_mes.valor, null);
});

test("proyectos: la copia solo sirve hasta la primera lectura; los ids conocidos se conservan", opciones, async () => {
    await pool.query(`INSERT INTO iniciativas VALUES (42, '${A} | Uno'), (7, 'Solo en la copia')`);
    const proyectos = crearProyectosPrisma({ pool, prismaPool: pool });
    assert.equal(await proyectos.usaApi(), false);
    assert.deepEqual((await proyectos.implementados()).map(p => p.id).sort((a, b) => a - b), [7, 42]);

    const p = escenario();
    p.inventario = [ini(A), ini(B), ini("03-N1-WIN-CO", { estado: "En Desarrollo", pais: "CO" })];
    await p.correr();
    assert.equal(await proyectos.usaApi(), true);
    const lista = await proyectos.implementados();
    assert.equal(lista.length, 2); // ni la copia ni lo no implementado
    assert.deepEqual(lista[0], { id: 42, nombre: A + " | X", pais_nombre: "Chile" });
    const idB = lista[1].id;
    assert.ok(idB >= 1000000);
    assert.equal(await proyectos.nombre(42), A + " | X");
    assert.equal(await proyectos.nombre(7), null);
    assert.deepEqual((await proyectos.paises()).map(x => x.nombre), ["Chile", "Colombia"]);

    await p.correr();
    assert.equal((await proyectos.implementados())[1].id, idB); // el id no cambia al repetir
    p.inventario = [ini(A)];
    await p.correr();
    assert.equal((await proyectos.implementados()).length, 1);
});

test("si la copia no responde no se asignan ids nuevos", opciones, async () => {
    const sync = crearSincronizacionPrisma({
        pool, crearCliente: () => ({ iniciativas: async () => [ini(A)] }), idsExistentes: async () => { throw new Error("sin conexión"); }
    });
    assert.equal((await sync.revisar({ forzar: true })).estado, "error");
    assert.equal(await contar("prisma_iniciativa"), 0);
});

test("horas mensuales: suma por mes, sin repartir ni duplicar", opciones, async () => {
    assert.equal((await horasMensuales(pool)).disponible, false);
    const p = escenario();
    p.mediciones = [med(A, "2026-08-01", "2026-08-31", 10), med(B, "2026-08-01", "2026-08-31", 5), med(A, "2026-10-01", "2026-10-31", 2.5),
        med(A, "2026-10-15", "2026-10-20", 99), med(B, "2026-09-15", "2026-10-14", 99), med(B, "2026-10-15", "2026-10-31", null)];
    await p.correr();
    const h = await horasMensuales(pool);
    assert.deepEqual(h.meses.map(m => [m.mes, m.horas, m.acumulado]), [[8, 15, 15], [9, 0, 15], [10, 2.5, 17.5]]);
    assert.equal(h.omitidas, 2);
    const id = (await crearProyectosPrisma({ pool, prismaPool: pool }).implementados())[0].id;
    assert.equal((await coberturaAnual({ pool, prismaPool: pool }, [id], 2026)).registros_en_anio, 3);
});

test("variables: cobertura, KPI, mediciones y cada estatus de ejecución", opciones, async () => {
    await pool.query(`INSERT INTO iniciativas VALUES (1, '${A} | Uno')`);
    const p = escenario();
    p.detalle = c => detalle(c, {
        cobertura: [{ cobertura: "AUTOMATIZADO" }, { cobertura: "AUTOMATIZADO" }, { cobertura: "NO_CUBIERTO" }],
        kpi: [{ nombre: "Reducción de HH (%)", meta_valor: 30, unidad: "%" }, { nombre: "Texto", meta_valor: null },
            { nombre: "Igual", meta_valor: 1 }, { nombre: "igual", meta_valor: 2 }]
    });
    p.ejecuciones = ["PARCIAL", "CANCELADA", "TIMEOUT", "TIMEOUT", "EXITOSA"].map(e => eje(A, "2026-10-10", { estatus_ejecucion: e }));
    p.mediciones = [{ ...med(A, "2026-10-01", "2026-10-31", 11.5), hh_estimadas_referencia: 20, ejecuciones_exitosas: 8, ejecuciones_fallidas: 0 }];
    await p.correr();
    const { v } = await variables(1);
    assert.deepEqual(["total", "automatizados", "no_cubiertos"].map(x => v["api_cobertura_elementos_" + x].valor), [3, 2, 1]);
    assert.equal(v.api_kpi_meta_reduccion_de_hh.valor, 30);
    assert.equal(v.api_kpi_meta_texto.valor, null);
    assert.equal(v.api_kpi_meta_igual.valor, null); // repetido: no se elige uno
    assert.deepEqual(["total", "exitosas", "otras", "parciales", "canceladas", "timeout"].map(x => v["api_ejecuciones_" + x].valor), [5, 1, 4, 1, 1, 2]);
    assert.equal(v.api_hh_estimadas_referencia.valor, 20);
    assert.equal(v.api_medicion_ejecuciones_exitosas.valor, 8);
    assert.equal(v.api_medicion_ejecuciones_fallidas.valor, 0);
});

test("entradas: solape de 5 minutos, sin repetidos, y agrega la que entró durante la lectura", opciones, async () => {
    const p = escenario();
    let r = await p.correr();
    assert.ok(!p.llamadas.includes("entradas")); // primera lectura: no hay instante previo
    const nueva = ini("03-N1-WIN-CL", { fecha_entrada: "2026-11-04T14:00:00.000000+00:00" });
    p.entradas = [ini(A), ini(B), nueva, nueva]; p.detalle = c => detalle(c);
    r = await p.correr();
    assert.equal(r.estado, "exito");
    assert.equal(p.desdeEntradas, "2026-10-02T09:55:00.000Z");
    assert.deepEqual(r.resumen.entradas, { leidas: 4, nuevas: 1, agregadas: 1 });
    assert.equal(await contar("prisma_iniciativa", "fuera_de_alcance_en IS NULL"), 3);
    p.inventario = [...p.inventario, nueva];
    r = await p.correr();
    assert.equal(r.resumen.entradas.nuevas, 0);
    assert.equal(await contar("prisma_iniciativa"), 3);
});

test("un fallo en entradas queda como error y no da de baja nada ni frena las demás fases", opciones, async () => {
    const p = escenario();
    await p.correr();
    p.falla = { entradas: new ErrorPrisma("FORMATO_INVALIDO", "x", { estado: 400 }) };
    p.mediciones = [med(A, "2026-10-01", "2026-10-31", 1)];
    const r = await p.correr();
    assert.deepEqual([r.estado, r.errores[0].fase, r.errores[0].codigo], ["error", "entradas", "FORMATO_INVALIDO"]);
    assert.equal(await contar("prisma_iniciativa", "fuera_de_alcance_en IS NULL"), 2);
    assert.equal(await contar("prisma_medicion"), 1);
});

test("cero iniciativas visibles desde el inicio es un éxito con 0, no un error ni datos inventados", opciones, async () => {
    const p = escenario();
    p.inventario = [];
    const r = await p.correr();
    assert.equal(r.estado, "exito");
    assert.equal(r.resumen.inventario.visibles, 0);
    assert.equal(await contar("prisma_iniciativa"), 0);
    await pool.query("INSERT INTO iniciativas VALUES (1, 'De la copia')");
    const con = url => crearProyectosPrisma({ pool, prismaPool: pool, env: { PRISMA_API_BASE_URL: url, PRISMA_SYNC_HABILITADA: "true" } });
    const e = await con("http://u:secreto@a.invalid").estado();
    assert.deepEqual([e.fuente, e.api.visibles, e.copia.implementadas, e.api.ambiente], ["api", 0, 1, "http://a.invalid"]);
    assert.deepEqual(await con("http://a.invalid").implementados(), []); // cero es cero: la copia no lo reemplaza
    assert.deepEqual(await con("http://a.invalid").paises(), []);
    assert.equal(await con("http://a.invalid").nombre(1), null);
    assert.equal((await con("http://b.invalid").estado()).api.visibles, null); // el 0 de otro ambiente no se le atribuye
});

test("ejemplos del contrato: cliente null se conserva, KPI sin meta y parámetros pendientes no valen cero", opciones, async () => {
    const C = "07-N1-WIN-CL", p = escenario();
    p.inventario = [ini(C, { nombre: "Automatización de respaldos" })];
    p.detalle = c => ({ ...ini(c), tecnologias: ["Oracle"],
        hh_estimadas: { estado_dato: "INFORMADO", valor: 12.5, unidad: "HH/mes", origen: "DECLARADO_EXCEL", validacion: "PENDIENTE" },
        parametros: { volumen_mensual: 100, unidad_volumen: null, distribucion: "PENDIENTE", frecuencia: "MENSUAL" },
        datos_reales: { metodologia: "EJECUCIONES", universo_elementos: 10, elementos_automatizados: 8, cobertura_pct: 80 },
        cobertura: [{ cliente: "Cliente", tecnologia: "Oracle", elemento: "srv-1", cobertura: "AUTOMATIZADO" }],
        kpi: [{ nombre: "Disponibilidad", tipo: null, meta_texto: "99 %", meta_valor: null, unidad: null, periodicidad: null }],
        multa: { aplica: true, monto: 80, unidad: "UF" } });
    p.mediciones = [{ ...med(C, "2026-10-01", "2026-10-31", 11.5), hh_estimadas_referencia: 12.5, ejecuciones_exitosas: 7, ejecuciones_fallidas: 1 }];
    p.ejecuciones = [eje(C, "2026-10-24", { tiempo_ejecucion: 252.4 })];
    await p.correr();
    const fila = await uno("SELECT proyecto_id, cliente FROM prisma_iniciativa");
    assert.equal(fila.cliente, null);
    const { v } = await variables(fila.proyecto_id);
    assert.equal(v.api_hh_reales.valor, 11.5);
    assert.equal(v.api_hh_estimadas_mes.valor, 12.5);
    assert.equal(v.api_ejecuciones_duracion_total_seg.valor, 252.4);
    assert.equal(v.api_kpi_meta_disponibilidad.valor, null);
    assert.equal(v.api_pct_n1.valor, null);
    assert.equal(v.api_medicion_ejecuciones_fallidas.valor, 1);
});
