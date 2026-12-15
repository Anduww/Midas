// Página de tipos de cambio (1 US$ = X en cada moneda). Los valores salen de la API de tipos de cambio:
// todos los usuarios los ven y admin_super o admin pueden pedir una lectura nueva con "Actualizar desde la API".
// Escribirlos a mano solo aparece si el servidor lo habilita (TIPOS_CAMBIO_MANUAL=true).
const API_TASAS = window.MIDAS_API || "http://localhost:3000";
const tokenTasas = sessionStorage.getItem("token");
const usuarioTasas = JSON.parse(sessionStorage.getItem("usuario") || "{}");
const puedeEditar = usuarioTasas.rol === "admin_super" || usuarioTasas.rol === "admin";
const idioma = Object.hasOwn(IDIOMAS_RESUMEN, localStorage.getItem("midas.idioma")) ? localStorage.getItem("midas.idioma") : "es";
const monedaElegida = localStorage.getItem("midas.moneda") || "USD";
let tipos = null;

if (!tokenTasas) window.location.replace("../auth/login.html");

function t(clave, datos = {}) {
    const texto = TEXTOS_RESUMEN[idioma][clave] ?? TEXTOS_RESUMEN.es[clave] ?? clave;
    return texto.replace(/\{(\w+)\}/g, (_, nombre) => datos[nombre] ?? "");
}
const locale = () => IDIOMAS_RESUMEN[idioma].locale;

function crear(etiqueta, clase, texto) {
    const elemento = document.createElement(etiqueta);
    if (clase) elemento.className = clase;
    if (texto !== undefined) elemento.textContent = texto;
    return elemento;
}

function avisar(texto, tipo) {
    const aviso = document.getElementById("avisoTasas");
    aviso.textContent = texto;
    aviso.classList.toggle("text-warning", tipo === "error");
    aviso.classList.toggle("text-success", tipo === "ok");
}

function textoActualizado(detalle) {
    if (!detalle) return "—";
    if (detalle.fuente === "api") {
        return t("valorAutomatico", { fecha: new Date(detalle.guardado_en).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) });
    }
    if (!detalle.actualizado_por) return t("valorInicial");
    return new Date(detalle.actualizado_en).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) + " · " +
        t("porUsuario", { nombre: detalle.actualizado_por });
}

function pintar() {
    const cuerpo = document.getElementById("tablaTasas");
    if (!tipos) {
        const fila = crear("tr");
        const celda = crear("td", "nota", t("tasaNoDisponible"));
        celda.colSpan = 4;
        fila.append(celda);
        cuerpo.replaceChildren(fila);
        return;
    }
    const nombresMoneda = new Intl.DisplayNames([locale()], { type: "currency" });
    const nombresPais = new Intl.DisplayNames([locale()], { type: "region" });
    cuerpo.replaceChildren(...MONEDAS_RESUMEN.map(({ codigo, paises }) => {
        const detalle = (tipos.detalle || []).find(d => d.moneda === codigo);
        const fila = crear("tr", codigo === monedaElegida ? "moneda-actual" : "");
        const nombre = crear("th", "", codigo);
        nombre.scope = "row";
        nombre.append(crear("small", "", nombresMoneda.of(codigo)));
        const tasa = crear("td");
        if (codigo === "USD") {
            tasa.append(crear("span", "tasas-base", "1 · " + t("monedaBase")));
        } else if (puedeEditar && tipos.manual_habilitado) {
            const formulario = crear("form", "moneda-editar");
            const campo = crear("input", "form-control form-control-sm");
            campo.type = "number";
            campo.step = "any";
            campo.min = "0";
            campo.required = true;
            campo.value = detalle ? detalle.tasa : "";
            campo.setAttribute("aria-label", "1 US$ = " + codigo);
            const guardar = crear("button", "btn btn-sm boton-barra", t("guardar"));
            guardar.type = "submit";
            formulario.append(campo, crear("span", "tasas-codigo", codigo), guardar);
            formulario.addEventListener("submit", evento => {
                evento.preventDefault();
                guardarTasa(codigo, campo.value, guardar);
            });
            tasa.append(formulario);
        } else {
            tasa.textContent = detalle ? Number(detalle.tasa).toLocaleString(locale(), { maximumFractionDigits: 6 }) + " " + codigo : "—";
        }
        fila.append(nombre, crear("td", "", paises.map(pais => nombresPais.of(pais)).join(", ")), tasa,
            crear("td", "nota", codigo === "USD" ? "—" : textoActualizado(detalle)));
        return fila;
    }));
}

async function guardarTasa(codigo, valor, boton) {
    if (!(Number(valor) > 0)) {
        avisar(t("tasaInvalida"), "error");
        return;
    }
    boton.disabled = true;
    try {
        const respuesta = await fetch(API_TASAS + "/tipos-cambio/" + codigo, {
            method: "PUT",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + tokenTasas },
            body: JSON.stringify({ tasa: Number(valor) })
        });
        const datos = await respuesta.json().catch(() => ({}));
        if (!respuesta.ok) {
            avisar(t("errorTasa", { mensaje: datos.mensaje || respuesta.status }), "error");
            return;
        }
        tipos = datos;
        pintar();
        avisar(t("tasaGuardada", { moneda: codigo }), "ok");
    } catch (error) {
        avisar(t("errorTasa", { mensaje: error.message }), "error");
    } finally {
        boton.disabled = false;
    }
}

async function actualizarDesdeApi() {
    const boton = document.getElementById("btnActualizarTasas");
    boton.disabled = true;
    boton.classList.add("girando");
    avisar(t("tasasActualizando"));
    try {
        const respuesta = await fetch(API_TASAS + "/tipos-cambio/actualizar", {
            method: "POST",
            headers: { Authorization: "Bearer " + tokenTasas }
        });
        const datos = await respuesta.json().catch(() => ({}));
        if (!respuesta.ok) {
            avisar(t("errorActualizarTasas", { mensaje: datos.mensaje || respuesta.status }), "error");
            return;
        }
        tipos = datos;
        pintar();
        avisar(t("tasasActualizadas", { n: datos.resultado ? datos.resultado.guardadas : "" }), "ok");
    } catch (error) {
        avisar(t("errorActualizarTasas", { mensaje: error.message }), "error");
    } finally {
        boton.disabled = false;
        boton.classList.remove("girando");
    }
}

async function cargar() {
    try {
        const respuesta = await fetch(API_TASAS + "/tipos-cambio", { headers: { Authorization: "Bearer " + tokenTasas } });
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        tipos = await respuesta.json();
    } catch (error) {
        console.warn("No se pudieron cargar los tipos de cambio:", error);
    }
    pintar();
}

document.documentElement.lang = idioma;
document.title = "MIDAS · " + t("navMonedas");
document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
document.querySelectorAll("[data-i18n-aria]").forEach(el => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
document.getElementById("btnPanelAdministracion").hidden = usuarioTasas.rol === "usuario";
avisar(t("ayudaMonedasApi"));
const botonActualizar = document.getElementById("btnActualizarTasas");
botonActualizar.hidden = !puedeEditar;
botonActualizar.addEventListener("click", actualizarDesdeApi);
pintar();
if (tokenTasas) cargar();
