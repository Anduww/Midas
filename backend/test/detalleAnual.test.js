const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mesAnterior, siguienteMes, mesesPorCerrar, generadoEnElMes, armarDetalleAnual } = require("../detalleAnual");
const { NIVELES } = require("../capas");

test("el detalle anual es el nivel 4 y tiene su ruta", () => {
    const nivel = NIVELES.find(n => n.nivel === 4);
    assert.equal(nivel.clave, "anual");
    assert.equal(nivel.ruta, "/api/capas/anual");
});

test("los meses cambian de año sin saltarse ninguno", () => {
    assert.equal(mesAnterior("2027-01"), "2026-12");
    assert.equal(mesAnterior("2026-12"), "2026-11");
    assert.equal(siguienteMes("2026-12"), "2027-01");
});

test("al pasar el mes se cierran solo los meses terminados que faltan", () => {
    // Sin nada guardado: desde enero del año en curso hasta el mes anterior al actual
    assert.deepEqual(mesesPorCerrar(new Set(), "2026-04"), ["2026-01", "2026-02", "2026-03"]);
    // Con enero y febrero guardados falta marzo; el mes en curso nunca se cierra
    assert.deepEqual(mesesPorCerrar(new Set(["2026-01", "2026-02"]), "2026-04"), ["2026-03"]);
    // Al llegar enero, diciembre pasa al anual aunque sea de otro año
    assert.deepEqual(mesesPorCerrar(new Set(["2026-01", "2026-11"]), "2027-01").slice(-1), ["2026-12"]);
    assert.deepEqual(mesesPorCerrar(new Set(["2026-01", "2026-02"]), "2026-03"), []);
});

test("lo generado en el mes es el acumulado menos el del mes anterior", () => {
    assert.equal(generadoEnElMes(150, 100), 50);
    assert.equal(generadoEnElMes(null, 100), null);
    assert.equal(generadoEnElMes(100, null), null);
});

test("el año suma los meses cerrados, convierte el ahorro con la tasa de cada mes y deja el mes en curso fuera del total", () => {
    const cierres = [
        { mes: "2026-01", grupo_id: 1, grupo_nombre: "Ahorro acumulado", valor: "100" },
        { mes: "2026-02", grupo_id: 1, grupo_nombre: "Ahorro acumulado", valor: "50" },
        { mes: "2026-01", grupo_id: 2, grupo_nombre: "Horas hombre ahorradas", valor: "8" },
        { mes: "2026-02", grupo_id: 2, grupo_nombre: "Horas hombre ahorradas", valor: "4" },
        { mes: "2025-12", grupo_id: 1, grupo_nombre: "Ahorro acumulado", valor: "999" }
    ];
    const enCurso = new Map([[1, { nombre: "Ahorro acumulado", valor: 30 }], [3, { nombre: "Ejecuciones", valor: 5 }]]);
    const tasas = { "2026-01": 4000, "2026-02": 3800, "2026-03": 3900 };
    const d = armarDetalleAnual({ anio: 2026, mesActual: "2026-03", cierres, enCurso, tasaDeMes: mes => tasas[mes] });

    const ahorro = d.grupos.find(g => g.id === 1);
    assert.equal(ahorro.total, 100 * 4000 + 50 * 3800);
    assert.equal(ahorro.meses_cerrados, 2);
    assert.equal(ahorro.categoria, "ahorro");
    // Las horas no se convierten
    assert.equal(d.grupos.find(g => g.id === 2).total, 12);
    // Un grupo que solo existe en el mes en curso aparece, pero su total sigue en 0
    assert.equal(d.grupos.find(g => g.id === 3).total, 0);
    assert.equal(d.meses.find(m => m.mes === "2026-03").valores[1], 30 * 3900);
    assert.deepEqual(d.meses.map(m => m.estado).slice(0, 4), ["cerrado", "cerrado", "en_curso", "pendiente"]);
    // Un mes de otro año no se mezcla
    assert.equal(d.meses.length, 12);
});
