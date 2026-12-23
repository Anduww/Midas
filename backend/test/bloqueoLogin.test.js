const test = require("node:test");
const assert = require("node:assert/strict");
const { crearBloqueoLogin, textoEspera } = require("../bloqueoLogin");

const MIN = 60 * 1000;
function conReloj() {
    const reloj = { t: 1_000_000 };
    return { reloj, b: crearBloqueoLogin({ ahora: () => reloj.t }) };
}

test("los primeros 4 fallos no bloquean", () => {
    const { b } = conReloj();
    for (let i = 0; i < 4; i++) assert.equal(b.registrarFallo("1.1.1.1"), 0);
    assert.equal(b.esperaRestanteMs("1.1.1.1"), 0);
});

test("del 5.º al 9.º fallo el bloqueo sube de 1 en 1 minuto", () => {
    const { b, reloj } = conReloj();
    for (let i = 0; i < 4; i++) b.registrarFallo("ip");
    const esperas = [];
    for (let i = 0; i < 5; i++) {
        esperas.push(b.registrarFallo("ip") / MIN);
        reloj.t += esperas.at(-1) * MIN; // se espera lo que pide antes de volver a fallar
    }
    assert.deepEqual(esperas, [1, 2, 3, 4, 5]);
});

test("mientras dura el bloqueo informa lo que falta, y después deja intentar", () => {
    const { b, reloj } = conReloj();
    for (let i = 0; i < 5; i++) b.registrarFallo("ip");
    assert.equal(b.esperaRestanteMs("ip"), MIN);
    reloj.t += 30 * 1000;
    assert.equal(b.esperaRestanteMs("ip"), 30 * 1000);
    reloj.t += 30 * 1000;
    assert.equal(b.esperaRestanteMs("ip"), 0);
});

test("el 10.º fallo bloquea 1 hora y después se empieza de cero", () => {
    const { b, reloj } = conReloj();
    let espera = 0;
    for (let i = 0; i < 10; i++) { espera = b.registrarFallo("ip"); reloj.t += espera; }
    assert.equal(espera, 60 * MIN);
    reloj.t -= 60 * MIN;
    assert.equal(b.esperaRestanteMs("ip"), 60 * MIN);
    reloj.t += 60 * MIN;
    assert.equal(b.esperaRestanteMs("ip"), 0);
    // vuelve a empezar: 4 fallos libres
    for (let i = 0; i < 4; i++) assert.equal(b.registrarFallo("ip"), 0);
    assert.equal(b.registrarFallo("ip"), MIN);
});

test("un acierto borra los fallos, y cada IP lleva su cuenta", () => {
    const { b } = conReloj();
    for (let i = 0; i < 4; i++) b.registrarFallo("a");
    b.registrarAcierto("a");
    assert.equal(b.registrarFallo("a"), 0);
    for (let i = 0; i < 4; i++) b.registrarFallo("b");
    assert.equal(b.registrarFallo("b"), MIN);
    assert.equal(b.esperaRestanteMs("a"), 0);
});

test("una hora sin fallar olvida los fallos anteriores", () => {
    const { b, reloj } = conReloj();
    for (let i = 0; i < 4; i++) b.registrarFallo("ip");
    reloj.t += 61 * MIN;
    assert.equal(b.registrarFallo("ip"), 0);
});

test("textoEspera", () => {
    assert.equal(textoEspera(MIN), "1 minuto");
    assert.equal(textoEspera(30 * 1000), "1 minuto");
    assert.equal(textoEspera(3 * MIN), "3 minutos");
    assert.equal(textoEspera(60 * MIN), "1 hora");
});
