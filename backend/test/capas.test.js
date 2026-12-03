const { test } = require("node:test");
const assert = require("node:assert/strict");
const { capaGlobal, capaIniciativa } = require("../capas");

const metrica = (id, proyecto, capa, grupo, nombreGrupo, valor, extra = {}) => ({
    id, nombre: "m" + id, proyecto_id: proyecto, proyecto_nombre: "0" + proyecto + "-CL | Iniciativa " + proyecto,
    pais_nombre: "Chile", tipo_resultado: "global", capa, grupo_global_id: grupo, grupo_global_nombre: nombreGrupo,
    valor, error: null, ...extra
});

const metricas = [
    metrica(1, 10, 3, 1, "Ahorro neto acumulado", 100),
    metrica(2, 20, 3, 1, "Ahorro neto acumulado", 50),
    metrica(3, 10, 2, 2, "Horas hombre por iniciativa", 8),
    metrica(4, 20, 3, 3, "Ejecuciones totales", null, { error: "Sin dato" })
];

test("el detalle global suma solo el nivel 3 por grupo y convierte el ahorro", () => {
    const capa = capaGlobal(metricas, { codigo: "COP", tasa: 4000 });
    const ahorro = capa.grupos.find(g => g.id === 1);
    assert.equal(ahorro.valor, 600000);
    assert.equal(ahorro.unidad, "COP");
    assert.deepEqual(ahorro.iniciativas.map(i => i.valor), [400000, 200000]);
    assert.equal(capa.grupos.some(g => g.id === 2), false);
    // Sin dato no es cero: el total queda sin informar
    assert.equal(capa.grupos.find(g => g.id === 3).valor, null);
});

test("el detalle por iniciativa incluye también lo que aporta al global", () => {
    const capa = capaIniciativa(metricas);
    const iniciativa = capa.iniciativas.find(i => i.proyecto_id === 10);
    assert.deepEqual(iniciativa.grupos.map(g => [g.nombre, g.nivel, g.valor]),
        [["Ahorro neto acumulado", 3, 100], ["Horas hombre por iniciativa", 2, 8]]);
    assert.equal(iniciativa.nombre, "Iniciativa 10");
    assert.equal(capaIniciativa(metricas, null, 20).iniciativas.length, 1);
});
