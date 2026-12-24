const test = require("node:test");
const assert = require("node:assert/strict");
const { compararInventario, compararMediciones, compararEjecuciones, cuadra } = require("../verificacionPrisma");

const ini = (codigo, extra = {}) => ({ codigo, nombre: "Bot " + codigo, estado: "Implementado", nivel: "N1", pais: "CL", torre: "T1", cliente: "C1", tipo: "x", categoria: "y", ...extra });

test("inventario idéntico cuadra", () => {
    const r = compararInventario([ini("A"), ini("B")], [ini("B"), ini("A")]);
    assert.equal(cuadra(r), true);
    assert.equal(r.totalPrisma, 2);
});

test("inventario: detecta lo que falta, lo que sobra y los campos distintos", () => {
    const r = compararInventario([ini("A"), ini("B"), ini("C", { pais: "CO" })], [ini("A", { nombre: "Otro" }), ini("C"), ini("Z")]);
    assert.deepEqual(r.soloEnPrisma, ["B"]);
    assert.deepEqual(r.soloEnMidas, ["Z"]);
    assert.deepEqual(r.diferentes.map(d => d.codigo + ":" + d.campo).sort(), ["A:nombre", "C:pais"]);
    assert.equal(cuadra(r), false);
});

test("inventario: null y vacío se tratan igual y se ignoran los espacios", () => {
    assert.equal(cuadra(compararInventario([ini("A", { torre: null })], [ini("A", { torre: " " })])), true);
});

const med = (c, desde, hh, estado = "CERRADO") => ({ codigo_iniciativa: c, periodo_desde: desde, periodo_hasta: "2026-12-31", hh_reales: hh, estado_hh: estado });
const medBd = (c, desde, hh, estado = "CERRADO") => ({ codigo: c, periodo_desde: desde, periodo_hasta: "2026-12-31", hh_reales: hh, estado_hh: estado });

test("mediciones: compara horas con tolerancia y fechas con o sin hora", () => {
    const ok = compararMediciones([med("A", "2026-12-01", 10.5)], [medBd("A", "2026-12-01T00:00:00.000Z", "10.5000")]);
    assert.equal(cuadra(ok), true);
    const mal = compararMediciones([med("A", "2026-12-01", 10.5), med("B", "2026-12-01", 3)], [medBd("A", "2026-12-01", 11)]);
    assert.equal(mal.diferentes[0].campo, "hh_reales");
    assert.equal(mal.soloEnPrisma.length, 1);
});

const ej = (c, dia, estatus, cantidad = 1) => ({ codigo_iniciativa: c, dia, estatus_ejecucion: estatus, cantidad });
const ejBd = (c, dia, estatus, cantidad = 1) => ({ codigo: c, dia, estatus, cantidad });

test("ejecuciones: mismo conteo, suma y estatus por iniciativa y día cuadra", () => {
    const r = compararEjecuciones([ej("A", "2026-12-01", "Exitoso", 5), ej("A", "2026-12-01", "Fallido", 2)],
        [ejBd("A", "2026-12-01", "Fallido", 2), ejBd("A", "2026-12-01", "Exitoso", 5)]);
    assert.equal(cuadra(r), true);
    assert.equal(r.totalPrisma, 2);
});

test("ejecuciones: una ejecución de menos o un estatus distinto no cuadra", () => {
    const menos = compararEjecuciones([ej("A", "2026-12-01", "Exitoso"), ej("A", "2026-12-01", "Exitoso")], [ejBd("A", "2026-12-01", "Exitoso")]);
    assert.equal(menos.diferentes.length, 1);
    const estatus = compararEjecuciones([ej("A", "2026-12-01", "Exitoso")], [ejBd("A", "2026-12-01", "Fallido")]);
    assert.equal(cuadra(estatus), false);
    const dia = compararEjecuciones([ej("A", "2026-12-02", "Exitoso")], []);
    assert.deepEqual(dia.soloEnPrisma, ["A|2026-12-02"]);
});
