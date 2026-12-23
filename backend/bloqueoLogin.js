// Bloqueo progresivo del inicio de sesión, por IP (en memoria: al reiniciar el servidor los contadores vuelven a cero).
// Hasta 4 fallos no pasa nada; del 5.º al 9.º cada fallo bloquea 1, 2, 3, 4 y 5 minutos; con el 10.º, 1 hora.
const MINUTO_MS = 60 * 1000;
const FALLOS_SIN_BLOQUEO = 4;
const FALLOS_BLOQUEO_LARGO = 10;
const BLOQUEO_LARGO_MS = 60 * MINUTO_MS;
// Si pasa una hora sin fallar, la cuenta de fallos empieza de cero
const OLVIDO_MS = 60 * MINUTO_MS;

function crearBloqueoLogin({ ahora = () => Date.now() } = {}) {
    const intentos = new Map(); // ip -> { fallos, ultimoFallo, bloqueadoHasta }

    function vigente(ip) {
        const e = intentos.get(ip);
        if (e && e.bloqueadoHasta <= ahora() && ahora() - e.ultimoFallo >= OLVIDO_MS) {
            intentos.delete(ip);
            return null;
        }
        return e || null;
    }

    // Milisegundos que faltan para poder volver a intentar (0 si puede)
    function esperaRestanteMs(ip) {
        const e = vigente(ip);
        return e ? Math.max(0, e.bloqueadoHasta - ahora()) : 0;
    }

    // Anota un fallo y devuelve cuánto queda bloqueado por él (0 si todavía no toca bloquear)
    function registrarFallo(ip) {
        const e = vigente(ip) || { fallos: 0, ultimoFallo: 0, bloqueadoHasta: 0 };
        e.fallos += 1;
        e.ultimoFallo = ahora();
        let espera = 0;
        if (e.fallos >= FALLOS_BLOQUEO_LARGO) espera = BLOQUEO_LARGO_MS;
        else if (e.fallos > FALLOS_SIN_BLOQUEO) espera = (e.fallos - FALLOS_SIN_BLOQUEO) * MINUTO_MS;
        e.bloqueadoHasta = espera ? ahora() + espera : 0;
        // Tras el bloqueo de 1 hora se empieza de nuevo
        if (e.fallos >= FALLOS_BLOQUEO_LARGO) e.fallos = 0;
        intentos.set(ip, e);
        return espera;
    }

    function registrarAcierto(ip) {
        intentos.delete(ip);
    }

    // Limpieza de entradas viejas para que el mapa no crezca sin fin
    function limpiar() {
        for (const ip of [...intentos.keys()]) vigente(ip);
    }

    return { esperaRestanteMs, registrarFallo, registrarAcierto, limpiar };
}

// "1 minuto", "5 minutos", "1 hora"
function textoEspera(ms) {
    const minutos = Math.ceil(ms / MINUTO_MS);
    if (minutos >= 60) return "1 hora";
    return minutos + (minutos === 1 ? " minuto" : " minutos");
}

module.exports = { crearBloqueoLogin, textoEspera };
