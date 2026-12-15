// Tipos de cambio mensuales: 1 US$ = X en cada moneda.
// El primer día de cada mes MIDAS lee los valores de una API de tipos de cambio y los guarda en
// public.tipo_cambio_mes como "el valor del mes". También lo revisa en cada reinicio del servidor:
// si el mes en curso todavía no tiene sus tasas (por ejemplo, el servidor estaba apagado el día 1
// o la API no respondió), las lee en ese momento. Un valor escrito a mano en el mes nunca se pisa.

const URL_POR_DEFECTO = "https://open.er-api.com/v6/latest/USD"; // ExchangeRate-API, sin clave
const REVISAR_CADA_MS = 60 * 60 * 1000; // una revisión por hora: así el cambio de mes se detecta el mismo día 1
const ESPERA_MAXIMA_MS = 15000;
const ZONA = "America/Santiago"; // la misma zona con la que PRISMA corta los días

const formatoDia = new Intl.DateTimeFormat("en-CA", { timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit" });
const mesDe = instante => formatoDia.format(instante).slice(0, 7) + "-01"; // AAAA-MM-01

async function prepararTablaTiposCambioMes(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS public.tipo_cambio_mes (
        mes             DATE NOT NULL,
        moneda          VARCHAR(3) NOT NULL,
        tasa            NUMERIC(18,6) NOT NULL CHECK (tasa > 0),
        fuente          VARCHAR(10) NOT NULL CHECK (fuente IN ('api', 'manual')),
        fecha_fuente    TIMESTAMPTZ,
        guardado_en     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        actualizado_por INTEGER,
        PRIMARY KEY (mes, moneda)
    )`);
}

// Acepta el formato de ExchangeRate-API (rates o conversion_rates) y de otras APIs con base USD
function leerTasas(cuerpo, monedas) {
    const tasas = cuerpo && (cuerpo.rates || cuerpo.conversion_rates);
    if (!tasas || typeof tasas !== "object") throw new Error("La respuesta no trae tasas");
    if (cuerpo.result && cuerpo.result !== "success") throw new Error("La API respondió: " + (cuerpo["error-type"] || cuerpo.result));
    const base = String(cuerpo.base_code || cuerpo.base || "USD").toUpperCase();
    if (base !== "USD") throw new Error("La API no usa el dólar como base (" + base + ")");
    const leidas = {};
    for (const moneda of monedas) {
        const tasa = Number(tasas[moneda]);
        if (Number.isFinite(tasa) && tasa > 0) leidas[moneda] = tasa;
    }
    const segundos = Number(cuerpo.time_last_update_unix);
    return { tasas: leidas, fecha: Number.isFinite(segundos) && segundos > 0 ? new Date(segundos * 1000) : null };
}

function crearTiposCambio({ pool, monedas, registrarLog = async () => {}, alGuardar = () => {}, fetch = globalThis.fetch, ahora = () => new Date() }) {
    const monedasApi = monedas.filter(m => m !== "USD");
    let enCurso = null;

    async function consultarApi(url) {
        const control = new AbortController();
        const reloj = setTimeout(() => control.abort(), ESPERA_MAXIMA_MS);
        try {
            const respuesta = await fetch(url, { signal: control.signal, headers: { Accept: "application/json" } });
            if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
            return leerTasas(await respuesta.json(), monedasApi);
        } finally {
            clearTimeout(reloj);
        }
    }

    // Guarda las tasas del mes en curso que falten. Con forzar=true las vuelve a leer todas y reemplaza las del mes
    // (botón "Actualizar desde la API"). Devuelve qué hizo, para el log y las pruebas.
    async function asegurarMes({ url = URL_POR_DEFECTO, motivo = "revision", forzar = false } = {}) {
        const mes = mesDe(ahora());
        const guardadas = forzar ? { rows: [] } : await pool.query("SELECT moneda FROM public.tipo_cambio_mes WHERE mes = $1", [mes]);
        const faltan = monedasApi.filter(m => !guardadas.rows.some(f => f.moneda === m));
        if (!faltan.length) return { mes, estado: "al_dia", guardadas: 0 };

        let leido;
        try {
            leido = await consultarApi(url);
        } catch (error) {
            const mensaje = error.name === "AbortError" ? "sin respuesta en " + ESPERA_MAXIMA_MS / 1000 + " s" : error.message;
            await registrarLog({
                nivel: "warn", origen: "tipos_cambio", accion: "leer_api",
                mensaje: "No se pudieron leer los tipos de cambio de " + mes.slice(0, 7) + ": " + mensaje + ". Se reintenta en 1 hora.",
                detalle: "Monedas pendientes: " + faltan.join(", ")
            });
            return { mes, estado: "error", error: mensaje, faltan };
        }

        const nuevas = faltan.filter(m => leido.tasas[m] !== undefined);
        const cliente = await pool.connect();
        try {
            await cliente.query("BEGIN");
            for (const moneda of nuevas) {
                // Sin forzar, ON CONFLICT DO NOTHING: si alguien la escribió a mano mientras tanto, gana la manual
                const r = await cliente.query(
                    `INSERT INTO public.tipo_cambio_mes (mes, moneda, tasa, fuente, fecha_fuente)
                     VALUES ($1, $2, $3, 'api', $4) ON CONFLICT (mes, moneda) ` + (forzar
                        ? `DO UPDATE SET tasa = EXCLUDED.tasa, fuente = 'api', fecha_fuente = EXCLUDED.fecha_fuente,
                              guardado_en = NOW(), actualizado_por = NULL`
                        : "DO NOTHING"),
                    [mes, moneda, leido.tasas[moneda], leido.fecha]);
                if (r.rowCount) {
                    await cliente.query(
                        `UPDATE public.tipo_cambio SET tasa = $1, actualizado_en = NOW(), actualizado_por = NULL WHERE moneda = $2`,
                        [leido.tasas[moneda], moneda]);
                }
            }
            await cliente.query("COMMIT");
        } catch (error) {
            await cliente.query("ROLLBACK").catch(() => {});
            throw error;
        } finally {
            cliente.release();
        }

        const sinDato = faltan.filter(m => !nuevas.includes(m));
        await registrarLog({
            nivel: sinDato.length ? "warn" : "info", origen: "tipos_cambio", accion: "guardar_mes",
            mensaje: "Tipos de cambio de " + mes.slice(0, 7) + " guardados desde la API (" + nuevas.length + " monedas" +
                (motivo === "arranque" ? ", al reiniciar el servidor" : motivo === "manual" ? ", a pedido de un administrador" : "") + ")" +
                (sinDato.length ? ". La API no trajo: " + sinDato.join(", ") : ""),
            detalle: nuevas.map(m => m + "=" + leido.tasas[m]).join(" ")
        });
        if (nuevas.length) alGuardar();
        return { mes, estado: sinDato.length ? "incompleto" : "guardado", guardadas: nuevas.length, faltan: sinDato };
    }

    // Una sola revisión a la vez (el arranque y el reloj pueden coincidir)
    function revisar(opciones = {}) {
        if (opciones.forzar) {
            // Espera la revisión en curso y después vuelve a leer todo
            const previa = enCurso ? enCurso.catch(() => {}) : Promise.resolve();
            enCurso = previa.then(() => asegurarMes(opciones)).finally(() => { enCurso = null; });
            return enCurso;
        }
        if (!enCurso) enCurso = asegurarMes(opciones).finally(() => { enCurso = null; });
        return enCurso;
    }

    const urlApi = (env = process.env) => env.TIPOS_CAMBIO_API_URL || URL_POR_DEFECTO;

    // Encendida salvo TIPOS_CAMBIO_AUTOMATICO=false
    function iniciar(env = process.env) {
        if (env.TIPOS_CAMBIO_AUTOMATICO === "false") return false;
        const url = urlApi(env);
        const tick = motivo => revisar({ url, motivo }).catch(error => console.error("No se pudieron revisar los tipos de cambio:", error.message));
        tick("arranque");
        setInterval(() => tick("revision"), REVISAR_CADA_MS).unref();
        return true;
    }

    // Lectura completa a pedido: reemplaza las tasas del mes en curso con las de la API
    const actualizarAhora = (env = process.env) => revisar({ url: urlApi(env), motivo: "manual", forzar: true });

    return { revisar, iniciar, asegurarMes, actualizarAhora };
}

module.exports = { crearTiposCambio, prepararTablaTiposCambioMes, leerTasas, mesDe, URL_POR_DEFECTO };
