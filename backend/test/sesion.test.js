const test = require("node:test");
const assert = require("node:assert/strict");
const sesion = require("../sesion");

test("leerCookies separa los pares y decodifica", () => {
    assert.deepEqual(sesion.leerCookies("a=1; midas_sesion=abc%2Bdef; vacia="), { a: "1", midas_sesion: "abc+def", vacia: "" });
    assert.deepEqual(sesion.leerCookies(undefined), {});
    assert.deepEqual(sesion.leerCookies("sin_igual; =x; z=%E0"), {});
});

test("la cookie de sesión es HttpOnly y SameSite=Strict, y Secure solo cuando corresponde", () => {
    const normal = sesion.cookieDeSesion("t.o.k", false);
    assert.match(normal, /^midas_sesion=t\.o\.k; /);
    assert.match(normal, /HttpOnly/);
    assert.match(normal, /SameSite=Strict/);
    assert.doesNotMatch(normal, /Secure/);
    assert.match(sesion.cookieDeSesion("x", true), /; Secure$/);
});

test("la cookie dura lo mismo que el token (4 horas = 14400 s)", () => {
    assert.match(sesion.cookieDeSesion("x", false, 4 * 3600), /^midas_sesion=x; Max-Age=14400; Path=\//);
    assert.doesNotMatch(sesion.cookieDeSesion("x", false), /Max-Age/);
});

test("la cookie vencida conserva los mismos atributos y expira ya", () => {
    const c = sesion.cookieVencida(true);
    assert.match(c, /Max-Age=0/);
    assert.match(c, /HttpOnly; SameSite=Strict; Secure$/);
});

test("esSegura respeta COOKIE_SECURE y, sin él, la conexión HTTPS", () => {
    assert.equal(sesion.esSegura({ secure: true }, {}), true);
    assert.equal(sesion.esSegura({ secure: false }, {}), false);
    assert.equal(sesion.esSegura({ secure: false }, { COOKIE_SECURE: "true" }), true);
    assert.equal(sesion.esSegura({ secure: true }, { COOKIE_SECURE: "false" }), false);
});

test("origenPermitido acepta el mismo host, la lista y las peticiones sin Origin", () => {
    assert.equal(sesion.origenPermitido(undefined, "midas:3000"), true);
    assert.equal(sesion.origenPermitido("http://midas:3000", "midas:3000"), true);
    assert.equal(sesion.origenPermitido("http://otro.com", "midas:3000"), false);
    assert.equal(sesion.origenPermitido("http://otro.com", "midas:3000", ["http://otro.com"]), true);
    assert.equal(sesion.origenPermitido("no es url", "midas:3000"), false);
});

test("origenesConCredenciales usa el Live Server por defecto y acepta una lista propia", () => {
    assert.deepEqual(sesion.origenesConCredenciales({}), ["http://localhost:5500", "http://127.0.0.1:5500"]);
    assert.deepEqual(sesion.origenesConCredenciales({ CORS_ORIGENES: "https://a.com, https://b.com" }), ["https://a.com", "https://b.com"]);
    assert.deepEqual(sesion.origenesConCredenciales({ CORS_ORIGENES: "" }), ["http://localhost:5500", "http://127.0.0.1:5500"]);
});
