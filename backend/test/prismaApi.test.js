// Respuestas simuladas: nunca se llama a PRISMA ni se usa un token real.
const test = require("node:test");
const assert = require("node:assert/strict");
const { crearClientePrisma, leerConfiguracion } = require("../prismaApi");

const TOKEN = "TOKEN-FALSO-DE-PRUEBA";
const env = { PRISMA_API_BASE_URL: "https://prisma.invalid", PRISMA_API_TOKEN: TOKEN };
const json = (estado, cuerpo) => new Response(JSON.stringify(cuerpo), { status: estado });
const pagina = (items, siguiente_cursor = null) => json(200, { items, siguiente_cursor });

function simular(...respuestas) {
    const llamadas = [], esperas = [];
    const cliente = crearClientePrisma({
        env,
        esperar: async ms => { esperas.push(ms); },
        fetch: async (url, opciones) => {
            llamadas.push({ url: new URL(url), opciones });
            assert.ok(respuestas.length, "llamada no prevista: " + url);
            const r = respuestas.shift();
            if (r instanceof Error) throw r;
            return r;
        }
    });
    return { cliente, llamadas, esperas };
}

test("configuración: informa lo que falta, sin valores por defecto", () => {
    assert.throws(() => leerConfiguracion({}), e => e.codigo === "CONFIGURACION_INCOMPLETA"
        && /PRISMA_API_BASE_URL, PRISMA_API_TOKEN/.test(e.message));
    assert.throws(() => leerConfiguracion({ PRISMA_API_BASE_URL: "https://x.invalid" }), /PRISMA_API_TOKEN/);
    for (const u of ["no-es-url", "ftp://x.invalid", "https://u:p@x.invalid", "https://x.invalid?a=1"]) {
        assert.throws(() => leerConfiguracion({ ...env, PRISMA_API_BASE_URL: u }), { codigo: "CONFIGURACION_INVALIDA" });
    }
});

test("configuración: la URL sirve con o sin /api/v1", () => {
    for (const u of ["https://x.invalid", "https://x.invalid/", "https://x.invalid/api/v1", "https://x.invalid/api/v1/"]) {
        assert.equal(leerConfiguracion({ ...env, PRISMA_API_BASE_URL: u }).base, "https://x.invalid/api/v1");
    }
});

test("recorre todas las páginas, solo con GET y token en la cabecera", async () => {
    const { cliente, llamadas } = simular(pagina([{ codigo: "A" }], "c+1="), pagina([{ codigo: "B" }]));
    assert.deepEqual(await cliente.iniciativas(), [{ codigo: "A" }, { codigo: "B" }]);
    assert.equal(llamadas[0].url.searchParams.get("limite"), "200");
    assert.equal(llamadas[1].url.searchParams.get("cursor"), "c+1=");
    for (const { url, opciones } of llamadas) {
        assert.equal(opciones.method, "GET");
        assert.equal(opciones.redirect, "manual");
        assert.equal(opciones.headers.Authorization, "Bearer " + TOKEN);
        assert.ok(!url.href.includes(TOKEN));
    }
});

test("si falla una página no devuelve una lista parcial", async () => {
    const { cliente } = simular(pagina([{ codigo: "A" }], "c1"), json(400, { error: "CURSOR_INVALIDO", mensaje: "x" }));
    await assert.rejects(cliente.iniciativas(), { codigo: "CURSOR_INVALIDO", estado: 400 });
});

test("400, 401, 403 y 404 no se reintentan y conservan su código", async () => {
    for (const [estado, error] of [[400, "PERIODO_DEPURADO"], [401, "NO_AUTENTICADO"],
        [403, "TIPO_NO_PERMITIDO"], [404, "INICIATIVA_NO_ENCONTRADA"]]) {
        const { cliente, llamadas } = simular(json(estado, { error, mensaje: "x" }));
        await assert.rejects(cliente.detalle("A"), { codigo: error, estado });
        assert.equal(llamadas.length, 1);
    }
});

test("reintenta red, timeout, 429 y 5xx con backoff y con límite", async () => {
    const ok = simular(new TypeError("red"), new DOMException("t", "TimeoutError"), json(503, {}), pagina([]));
    assert.deepEqual(await ok.cliente.iniciativas(), []);
    assert.deepEqual(ok.esperas, [1000, 2000, 4000]);
    const mal = simular(json(429, {}), json(500, {}), json(502, {}), json(503, {}));
    await assert.rejects(mal.cliente.iniciativas(), { codigo: "HTTP_503" });
    assert.equal(mal.llamadas.length, 4);
});

test("el timeout corta una petición que no responde", async () => {
    const cliente = crearClientePrisma({
        env, timeoutMs: 20, reintentos: 0,
        fetch: (u, { signal }) => new Promise((ok, mal) => {
            const vivo = setTimeout(ok, 5000); // mantiene vivo el proceso hasta el timeout
            signal.addEventListener("abort", () => { clearTimeout(vivo); mal(signal.reason); });
        })
    });
    await assert.rejects(cliente.iniciativas(), { codigo: "TIEMPO_AGOTADO" });
});

test("rechaza respuestas fuera de contrato, redirecciones y cursores repetidos", async () => {
    for (const r of [new Response("<html>"), json(200, {}), json(200, { items: [] }), json(200, [])]) {
        await assert.rejects(simular(r).cliente.iniciativas(), { codigo: "RESPUESTA_INVALIDA" });
    }
    const redireccion = new Response(null, { status: 302, headers: { Location: "https://otro.invalid" } });
    await assert.rejects(simular(redireccion).cliente.iniciativas(), { codigo: "HTTP_302" });
    await assert.rejects(simular(pagina([], "c"), pagina([], "c")).cliente.iniciativas(), { codigo: "CURSOR_REPETIDO" });
});

test("conserva los nulos y los estados tal como llegan", async () => {
    const d = { codigo: "A", hh_estimadas: { estado_dato: "NO_INFORMADO", valor: null }, parametros: { distribucion: "PENDIENTE" } };
    assert.deepEqual(await simular(json(200, d)).cliente.detalle("A"), d);
});

test("codifica el instante, los filtros y el código", async () => {
    const { cliente, llamadas } = simular(pagina([]), pagina([]), pagina([]), pagina([]), json(200, {}));
    await cliente.entradas("2026-11-20T10:00:00+00:00");
    await cliente.salidas("2026-11-20T10:00:00+00:00");
    await cliente.mediciones({ mes: "2026-10" });
    await cliente.ejecuciones({ dia: "2026-11-24", iniciativa: "A" });
    await cliente.detalle("A/../B");
    assert.ok(llamadas[0].url.search.includes("%2B00%3A00"));
    assert.deepEqual(llamadas.map(l => l.url.pathname), ["/api/v1/iniciativas/entradas", "/api/v1/iniciativas/salidas",
        "/api/v1/mediciones", "/api/v1/ejecuciones", "/api/v1/iniciativas/A%2F..%2FB"]);
    assert.equal(llamadas[3].url.searchParams.get("iniciativa"), "A");
});

test("/health va en la raíz y sin token", async () => {
    const { cliente, llamadas } = simular(json(200, { status: "ok" }));
    assert.deepEqual(await cliente.salud(), { status: "ok" });
    assert.equal(llamadas[0].url.pathname, "/health");
    assert.equal(llamadas[0].opciones.headers.Authorization, undefined);
});

test("el token no aparece en los errores, aunque PRISMA o la red lo devuelvan", async () => {
    for (const r of [json(400, { error: "X", mensaje: "valor " + TOKEN }), json(401, { error: TOKEN })]) {
        await assert.rejects(simular(r).cliente.iniciativas(), e => !(e.stack + JSON.stringify(e)).includes(TOKEN));
    }
    const red = simular(...Array.from({ length: 4 }, () => new Error("fallo " + TOKEN)));
    await assert.rejects(red.cliente.iniciativas(), e => e.codigo === "ERROR_RED" && !(e.stack + JSON.stringify(e)).includes(TOKEN));
});
