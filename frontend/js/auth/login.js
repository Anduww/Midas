const API = window.MIDAS_API || "http://localhost:3000";

const inputEmail = document.getElementById("email");
const inputPassword = document.getElementById("password");
const boton = document.getElementById("btnLogin");
const formulario = document.getElementById("formLogin");
let loginEnCurso = false;
let bloqueado = false; // true mientras corre la cuenta regresiva de un bloqueo

// Limpieza: borra cualquier sesión vieja que haya quedado en localStorage
localStorage.removeItem("token"); // versiones anteriores guardaban el token en el navegador
sessionStorage.removeItem("token");
localStorage.removeItem("usuario");

// Tras un bloqueo, el botón queda desactivado con la cuenta regresiva
function esperarDesbloqueo(segundos) {
    const fin = Date.now() + segundos * 1000;
    boton.disabled = true;
    bloqueado = true;
    const pintar = () => {
        const falta = Math.ceil((fin - Date.now()) / 1000);
        if (falta <= 0) {
            window.clearInterval(reloj);
            bloqueado = false;
            boton.disabled = false;
            boton.textContent = "Iniciar sesión";
            return;
        }
        const h = Math.floor(falta / 3600), m = Math.floor(falta % 3600 / 60), sg = falta % 60;
        boton.textContent = "Reintenta en " + (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(sg).padStart(2, "0");
    };
    const reloj = window.setInterval(pintar, 1000);
    pintar();
}

async function iniciarSesion(evento) {
    evento.preventDefault();
    if (loginEnCurso) return;
    loginEnCurso = true;
    boton.disabled = true;
    boton.textContent = "Validando credenciales…";
    try {
        const respuesta = await fetch(API + "/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: inputEmail.value,
                password: inputPassword.value
            })
        });

        let data;
        try {
            data = await respuesta.json();
        } catch (error) {
            data = {};
        }

        // Si el servidor rechazó el login, mostrar su mensaje en una tarjeta
        // (naranja y más duradera para cuenta desactivada, roja para los demás errores)
        if (!respuesta.ok) {
            mostrarToast(data.mensaje || "No se pudo iniciar sesión. Revisa tus credenciales e inténtalo de nuevo.",
                ["DESACTIVADA", "BLOQUEADO"].includes(data.codigo) ? "aviso" : "error");
            if (data.codigo === "BLOQUEADO" && data.segundos > 0) esperarDesbloqueo(data.segundos);
            return;
        }

        if (!data.usuario || typeof data.usuario !== "object") {
            mostrarToast("El servidor respondió sin los datos de sesión esperados.", "error");
            return;
        }

        // El token ya viene en una cookie HttpOnly; aquí solo se guardan los datos del usuario (solo duran mientras la pestaña esté abierta) y pasar al dashboard
        sessionStorage.setItem("usuario", JSON.stringify(data.usuario));
        sessionStorage.setItem("midas.transicionInicio", "1");
        document.getElementById("transicionSonda").classList.add("conectando");
        document.getElementById("transicionSonda").setAttribute("aria-hidden", "false");
        const esperaTransicion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 120 : 350;
        await new Promise(resolve => window.setTimeout(resolve, esperaTransicion));
        window.location.replace("../resumen/inicio.html");

    } catch (error) {
        mostrarToast("No se pudo conectar con el servidor", "error");
    } finally {
        if (window.location.pathname.endsWith("/login.html") && loginEnCurso) {
            loginEnCurso = false;
            if (!bloqueado) {
                boton.disabled = false;
                boton.textContent = "Iniciar sesión";
            }
        }
    }
}

formulario.addEventListener("submit", iniciarSesion);