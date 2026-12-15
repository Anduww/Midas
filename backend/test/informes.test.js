const test = require("node:test");
const assert = require("node:assert");
const { crearInformes, aCsv, celdaCsv, leerMes, convertir } = require("../informes");

test("leerMes acepta AAAA-MM y rechaza meses futuros o mal escritos", () => {
    const hoy = new Date("2026-12-15T15:00:00Z");
    assert.strictEqual(leerMes({}, hoy), "2026-12");
    assert.strictEqual(leerMes({ mes: "2026-11" }, hoy), "2026-11");
    assert.throws(() => leerMes({ mes: "2027-01" }, hoy), /todavía no llega/);
    assert.throws(() => leerMes({ mes: "2026-13" }, hoy), /AAAA-MM/);
});

test("convertir multiplica solo los montos", () => {
    const fila = convertir({ ahorro: 10, ahorro_mensual: 20, horas: 5, ejecuciones: 3, ahorro_ejecuciones: null }, 4000);
    assert.deepStrictEqual(fila, { ahorro: 40000, ahorro_mensual: 80000, horas: 5, ejecuciones: 3, ahorro_ejecuciones: null });
});

test("el CSV escapa comas, comillas y fórmulas, y empieza con BOM para Excel", () => {
    assert.strictEqual(celdaCsv('Iniciativa "A", Chile'), '"Iniciativa ""A"", Chile"');
    assert.strictEqual(celdaCsv("=HYPERLINK(1)"), "'=HYPERLINK(1)");
    assert.strictEqual(celdaCsv(null), "");
    assert.strictEqual(celdaCsv(1 / 3), "0.333333");
    assert.strictEqual(aCsv(["a", "b"], [{ a: 1, b: "x" }]), "﻿a,b\r\n1,x\r\n");
});

test("el informe mensual suma lo generado por cada iniciativa y lo convierte con la tasa del mes", async () => {
    const { informeMensual } = crearInformes({
        detalleEjecuciones: async () => ({
            cerrado: false, dias_mes: 31, dias_transcurridos: 14,
            totales: { total: 10, exitosas: 8, fallidas: 2, parciales: 0, canceladas: 0, timeout: 0, cantidad: 16, ahorro: 90, minutos: 120 },
            por_iniciativa: [{ codigo: "A", total: 10, exitosas: 8, fallidas: 2, parciales: 0, canceladas: 0, timeout: 0, ahorro: 90 }],
            generado_por_iniciativa: [
                { codigo: "A", nombre: "Uno", ahorro_mensual: 200, ahorro: 90, horas: 6, ejecuciones: 10, exitosas: 8 },
                { codigo: "B", nombre: "Dos", ahorro_mensual: 100, ahorro: 45, horas: 3, ejecuciones: 0, exitosas: 0 }
            ]
        }),
        tasaDelMes: async (moneda, mes) => ({ moneda, tasa: 2, mes, fuente: "api" }),
        historialTiposCambio: async () => []
    });
    const informe = await informeMensual("2026-12", "COP");
    assert.strictEqual(informe.totales.ahorro, 270);            // (90 + 45) x 2
    assert.strictEqual(informe.totales.ahorro_ejecuciones, 180); // solo las que corrieron
    assert.strictEqual(informe.totales.horas, 9);                // las horas no se convierten
    assert.strictEqual(informe.totales.tasa_exito, 0.8);
    assert.strictEqual(informe.totales.iniciativas_con_ejecuciones, 1);
    assert.deepStrictEqual(informe.por_iniciativa.map(f => f.codigo), ["A", "B"]);
    assert.strictEqual(informe.por_iniciativa[1].ahorro_ejecuciones, 0);
});
