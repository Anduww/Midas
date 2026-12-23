const test = require("node:test");
const assert = require("node:assert");
const { crearInformes, aCsv, celdaCsv, leerMes, convertir, mesesEntre } = require("../informes");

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

test("mesesEntre cruza el cambio de año", () => {
    assert.deepStrictEqual(mesesEntre("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
    assert.deepStrictEqual(mesesEntre("2026-12", "2026-12"), ["2026-12"]);
});

test("el informe completo va solo desde el primer mes con datos hasta el mes en curso", async () => {
    const pedidos = [];
    const { informeTodo } = crearInformes({
        ahora: () => new Date("2027-01-10T15:00:00Z"),
        detalleEjecuciones: async ({ mes }) => {
            pedidos.push(mes);
            return {
                meses: ["2027-01", "2026-12", "2026-11"], cerrado: mes === "2026-11", dias_mes: 30, dias_transcurridos: 9,
                totales: { total: 2, exitosas: 2, fallidas: 0, parciales: 0, canceladas: 0, timeout: 0, cantidad: 4, ahorro: 10, minutos: 60 },
                por_iniciativa: [{ codigo: "A", total: 2, exitosas: 2, ahorro: 10 }],
                generado_por_iniciativa: [{ codigo: "A", nombre: "Uno", ahorro: 10, horas: 1, ejecuciones: 2, exitosas: 2 }],
                ejecuciones: mes === "2026-11" ? [] : [{ codigo: "A", estatus: "EXITOSA", ahorro: 5 }, { codigo: "A", estatus: "EXITOSA", ahorro: 5 }]
            };
        },
        tasaDelMes: async (moneda, mes) => ({ moneda, tasa: 1, mes, fuente: "base" }),
        historialTiposCambio: async () => []
    });
    const todo = await informeTodo("USD", null);
    assert.strictEqual(todo.desde, "2026-11");
    assert.strictEqual(todo.hasta, "2027-01");
    assert.deepStrictEqual(todo.meses.map(m => m.mes), ["2026-11", "2026-12", "2027-01"]);
    assert.strictEqual(todo.iniciativas.length, 3);
    assert.strictEqual(todo.ejecuciones.length, 4); // noviembre ya cerró: sin detalle
    assert.strictEqual(todo.total.ahorro, 30);
    assert.strictEqual(todo.total.ejecuciones, 6);
});
