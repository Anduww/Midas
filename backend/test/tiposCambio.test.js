const test = require("node:test");
const assert = require("node:assert");
const { crearTiposCambio, crearRelojApi, leerTasas, mesDe } = require("../tiposCambio");

const MONEDAS = ["USD", "COP", "CLP"];

// Base falsa: guarda las filas de tipo_cambio_mes y las tasas vigentes en memoria
// guardadoEn imita el NOW() de la base
function basePrueba(filasIniciales = [], guardadoEn = () => new Date("2027-01-01T15:00:00Z")) {
    const filas = [...filasIniciales];
    const vigentes = {};
    const consulta = async (sql, params = []) => {
        if (/^SELECT moneda, fuente, guardado_en FROM public.tipo_cambio_mes/.test(sql)) {
            return { rows: filas.filter(f => f.mes === params[0]) };
        }
        if (/INSERT INTO public.tipo_cambio_mes/.test(sql)) {
            const previa = filas.find(f => f.mes === params[0] && f.moneda === params[1]);
            if (previa && previa.fuente !== "api") return { rowCount: 0 }; // la manual no se pisa
            if (previa) { Object.assign(previa, { tasa: params[2], guardado_en: guardadoEn() }); return { rowCount: 1 }; }
            filas.push({ mes: params[0], moneda: params[1], tasa: params[2], fuente: "api", guardado_en: guardadoEn() });
            return { rowCount: 1 };
        }
        if (/UPDATE public.tipo_cambio/.test(sql)) { vigentes[params[1]] = params[0]; return { rowCount: 1 }; }
        return { rows: [], rowCount: 0 };
    };
    return {
        filas, vigentes,
        query: consulta,
        connect: async () => ({ query: consulta, release() {} })
    };
}

const respuestaApi = (tasas, extra = {}) => async () => ({
    ok: true,
    json: async () => ({ result: "success", base_code: "USD", time_last_update_unix: 1765756800, rates: tasas, ...extra })
});

test("leerTasas toma solo las monedas pedidas y valida la base", () => {
    const leido = leerTasas({ result: "success", base_code: "USD", rates: { COP: 3494.2, CLP: 1023.1, EUR: 0.9 } }, ["COP", "CLP"]);
    assert.deepStrictEqual(leido.tasas, { COP: 3494.2, CLP: 1023.1 });
    assert.strictEqual(leerTasas({ base_code: "USD", rates: { USD: 1 } }, ["USD"]).tasas.USD, 1);
    assert.throws(() => leerTasas({ base_code: "EUR", rates: { COP: 1 } }, ["COP"]), /dólar/);
    assert.throws(() => leerTasas({ result: "error", "error-type": "invalid-key", rates: {} }, ["COP"]), /invalid-key/);
    // ExchangeRate-API con clave usa conversion_rates
    assert.deepStrictEqual(leerTasas({ base_code: "USD", conversion_rates: { COP: 4000 } }, ["COP"]).tasas, { COP: 4000 });
});

test("el mes se cuenta en la zona de PRISMA", () => {
    assert.strictEqual(mesDe(new Date("2026-12-01T12:00:00Z")), "2026-12-01");
    // 1 de enero 02:00 UTC todavía es 31 de diciembre en Santiago
    assert.strictEqual(mesDe(new Date("2027-01-01T02:00:00Z")), "2026-12-01");
});

test("guarda las tasas del mes que faltan y actualiza la vigente", async () => {
    const pool = basePrueba();
    let avisos = 0;
    const servicio = crearTiposCambio({
        pool, monedas: MONEDAS, alGuardar: () => { avisos++; },
        fetch: respuestaApi({ COP: 3494.2, CLP: 1023.1 }), ahora: () => new Date("2027-01-01T15:00:00Z")
    });
    const resultado = await servicio.asegurarMes();
    assert.strictEqual(resultado.estado, "guardado");
    assert.strictEqual(resultado.mes, "2027-01-01");
    assert.strictEqual(pool.filas.length, 3); // USD, COP y CLP: el dólar también queda registrado desde la API
    assert.deepStrictEqual(pool.vigentes, { USD: 1, COP: 3494.2, CLP: 1023.1 });
    assert.strictEqual(avisos, 1);
    // Otra revisión el mismo mes (otro reinicio): no vuelve a llamar a la API
    const sinLlamar = crearTiposCambio({ pool, monedas: MONEDAS, fetch: async () => { throw new Error("no debe llamarse"); },
        ahora: () => new Date("2027-01-02T14:59:00Z") });
    assert.strictEqual((await sinLlamar.asegurarMes()).estado, "al_dia");
});

test("una tasa escrita a mano en el mes no se reemplaza", async () => {
    const pool = basePrueba([{ mes: "2027-01-01", moneda: "COP", tasa: 4100, fuente: "manual" }]);
    const servicio = crearTiposCambio({ pool, monedas: MONEDAS, fetch: respuestaApi({ COP: 3494.2, CLP: 1023.1 }),
        ahora: () => new Date("2027-01-01T15:00:00Z") });
    const resultado = await servicio.asegurarMes();
    assert.strictEqual(resultado.guardadas, 2);
    assert.strictEqual(pool.filas.find(f => f.moneda === "COP").tasa, 4100);
    assert.deepStrictEqual(pool.vigentes, { USD: 1, CLP: 1023.1 });
});

test("si la API falla, no guarda nada y lo deja en el log para reintentar", async () => {
    const pool = basePrueba();
    const logs = [];
    const servicio = crearTiposCambio({ pool, monedas: MONEDAS, registrarLog: async l => { logs.push(l); },
        fetch: async () => ({ ok: false, status: 503 }), ahora: () => new Date("2027-01-01T15:00:00Z") });
    const resultado = await servicio.asegurarMes();
    assert.strictEqual(resultado.estado, "error");
    assert.deepStrictEqual(resultado.faltan, ["USD", "COP", "CLP"]);
    assert.strictEqual(pool.filas.length, 0);
    assert.match(logs[0].mensaje, /HTTP 503/);
});

test("se puede apagar con TIPOS_CAMBIO_AUTOMATICO=false", () => {
    const servicio = crearTiposCambio({ pool: basePrueba(), monedas: MONEDAS });
    assert.strictEqual(servicio.iniciar({ TIPOS_CAMBIO_AUTOMATICO: "false" }), false);
});

test("el valor del mes queda fijo: aunque pasen días no se vuelve a leer, y solo se completan las que faltan", async () => {
    const ahora = new Date("2027-01-15T15:00:00Z");
    const pool = basePrueba([
        { mes: "2027-01-01", moneda: "USD", tasa: 1, fuente: "api", guardado_en: new Date("2027-01-01T16:00:00Z") },
        { mes: "2027-01-01", moneda: "COP", tasa: 4100, fuente: "manual", guardado_en: new Date("2027-01-02T10:00:00Z") },
        { mes: "2027-01-01", moneda: "CLP", tasa: 900, fuente: "api", guardado_en: new Date("2027-01-01T15:00:00Z") }
    ], () => ahora);
    const pedidas = [];
    const servicio = crearTiposCambio({ pool, monedas: MONEDAS, ahora: () => ahora,
        fetch: async (...args) => { pedidas.push(args); return respuestaApi({ COP: 3494.2, CLP: 1023.1 })(); } });
    const resultado = await servicio.asegurarMes();
    assert.strictEqual(pedidas.length, 0);
    assert.strictEqual(resultado.estado, "al_dia");
    assert.deepStrictEqual(pool.filas.map(f => [f.moneda, f.tasa, f.fuente]), [["USD", 1, "api"], ["COP", 4100, "manual"], ["CLP", 900, "api"]]);
    assert.deepStrictEqual(pool.vigentes, {});
});

test("el reloj usa la fecha de la API y no la del servidor", async () => {
    const local = new Date("2026-12-31T10:00:00Z"); // servidor atrasado
    const reloj = crearRelojApi({
        relojLocal: () => local,
        fuentes: [{ nombre: "falsa", url: "x", leer: async r => new Date((await r.json()).d) }],
        fetch: async () => ({ ok: true, json: async () => ({ d: "2027-01-01T15:00:00Z" }) })
    });
    await reloj.actualizar();
    assert.equal(reloj.fuente(), "falsa");
    assert.equal(mesDe(reloj.ahora()), "2027-01-01");
});

test("si la primera API de fechas falla, prueba la siguiente; si todas fallan usa el reloj local", async () => {
    const local = new Date("2027-02-10T12:00:00Z");
    const fuentes = [
        { nombre: "a", url: "a", leer: async () => new Date("2030-01-01") },
        { nombre: "b", url: "b", leer: async () => new Date("2027-02-10T12:00:00Z") }
    ];
    const a = crearRelojApi({ relojLocal: () => local, fuentes, fetch: async url => url === "a" ? { ok: false } : { ok: true } });
    await a.actualizar();
    assert.equal(a.fuente(), "b");
    const todasFallan = crearRelojApi({ relojLocal: () => local, fuentes, fetch: async () => { throw new Error("sin red"); } });
    await todasFallan.actualizar();
    assert.equal(todasFallan.fuente(), null);
    assert.equal(todasFallan.ahora().getTime(), local.getTime());
});
