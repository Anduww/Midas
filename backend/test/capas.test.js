const { test } = require("node:test");
const assert = require("node:assert/strict");
const { capaGlobal, capaIniciativa, ahorroMensualPorIniciativa, valoresPorIniciativa } = require("../capas");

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

test("el detalle por iniciativa muestra solo el nivel 2: lo global no se repite", () => {
    const capa = capaIniciativa(metricas);
    const iniciativa = capa.iniciativas.find(i => i.proyecto_id === 10);
    assert.deepEqual(iniciativa.grupos.map(g => [g.nombre, g.nivel, g.valor]), [["Horas hombre por iniciativa", 2, 8]]);
    assert.equal(iniciativa.nombre, "Iniciativa 10");
    // La iniciativa 20 solo tiene métricas globales
    assert.equal(capaIniciativa(metricas, null, 20).iniciativas.length, 0);
});

test("el ahorro mensual de cada iniciativa sale de su métrica de ahorro mensual de nivel 2", () => {
    const lista = [
        metrica(1, 10, 2, null, null, 3225, { nombre: "Ahorro mensual" }),
        metrica(2, 10, 3, 1, "Ahorro neto acumulado", 18544),
        metrica(3, 20, 2, null, null, null, { nombre: "Ahorro mensual", error: "Sin dato" }),
        metrica(4, 30, 2, null, null, 80, { nombre: "Ahorro semanal" }),
        metrica(7, 50, 2, null, null, 9, { nombre: "Ahorro por caso" }),
        metrica(5, 40, 2, null, null, 12, { nombre: "Minutos ahorrados por caso" })
    ];
    const ahorro = ahorroMensualPorIniciativa(lista);
    assert.equal(ahorro.get("10"), 3225);
    assert.equal(ahorro.get("20"), null);
    assert.equal(ahorro.get("30"), 80);
    assert.equal(ahorro.has("40"), false);
    // Un ahorro "por caso" no es un valor del mes
    assert.equal(ahorro.has("50"), false);
});

test("los valores de cada iniciativa para sus ejecuciones salen de sus métricas de nivel 2", () => {
    const lista = [
        metrica(1, 10, 2, null, null, 3225, { nombre: "Ahorro mensual" }),
        metrica(2, 10, 2, null, null, 180, { nombre: "Horas hombre ahorradas por mes" }),
        metrica(3, 10, 2, null, null, 25, { nombre: "Minutos ahorrados por caso" }),
        metrica(4, 10, 2, null, null, 72, { nombre: "Cobertura de automatización" }),
        metrica(5, 10, 3, null, null, 9000, { nombre: "Horas hombre ahorradas por mes" }),
        metrica(6, 20, 2, null, null, 50, { nombre: "Ahorro mensual" })
    ];
    const valores = valoresPorIniciativa(lista);
    assert.deepEqual(valores.get("10"), { ahorro_mensual: 3225, horas_mensual: 180, minutos_por_caso: 25 });
    assert.deepEqual(valores.get("20"), { ahorro_mensual: 50, horas_mensual: null, minutos_por_caso: null });
});
