const test = require("node:test");
const assert = require("node:assert/strict");
const { ErrorSinDato, ErrorEcuacion, construirContexto, evaluar } = require("../ecuaciones");

const ctx = (prisma, propias = [], metricas = []) => construirContexto(1, propias, metricas, prisma);
const v = (nombre, valor, motivo = null) => ({ nombre, valor, motivo });

test("calcula con variables de PRISMA, personalizadas y otras métricas", () => {
    const c = ctx([v("api_hh_reales", 10), v("api_hh_reales_x", 99)], [{ nombre: "Valor hora", valor: "2.5", proyecto_id: null }],
        [{ nombre: "Ahorro", ecuacion: "api_hh_reales * Valor hora" }]);
    assert.equal(evaluar("api_hh_reales * Valor hora", c).valor, 25);
    assert.equal(evaluar("(Ahorro + 5) / 2", c).valor, 15);
});

test("un cero real se calcula; un dato faltante se informa con su motivo y nunca vale cero", () => {
    const c = ctx([v("api_ejecuciones_total", 0), v("api_hh_reales", null, "Sin mediciones validadas con HH")],
        [{ nombre: "API_HH_REALES", valor: "7", proyecto_id: null }]);
    assert.equal(evaluar("api_ejecuciones_total + 1", c).valor, 1);
    assert.throws(() => evaluar("api_hh_reales + 1", c), e => e instanceof ErrorSinDato && /Sin mediciones validadas/.test(e.message));
    assert.throws(() => evaluar("api_inventada + 1", c), e => e instanceof ErrorEcuacion && !(e instanceof ErrorSinDato));
});
