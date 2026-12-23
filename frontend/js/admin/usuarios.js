// Página de Usuarios: cuentas (con su editor lateral, sin modal) y la matriz de Roles y permisos.
// Todo se arma con textContent: nunca se interpreta HTML que venga de la base.
const API = window.MIDAS_API || "http://localhost:3000";
const sesionUsuarios = sessionStorage.getItem("usuario") !== null; // la sesión real vive en una cookie HttpOnly
const usuario = JSON.parse(sessionStorage.getItem("usuario") || "{}");
const esSuper = usuario.rol === "admin_super";
const puedeCuentas = puedeMidas("usuarios.gestionar");
const puedeEliminar = puedeMidas("usuarios.eliminar");

if (!sesionUsuarios) window.location.replace("../auth/login.html");

aplicarPermisosMidas();

const ICONO_ROL = { admin_super: "bi-shield-fill-check", admin: "bi-shield-check", usuario: "bi-person" };
const ETIQUETA_ESTADO = { activo: "Activa", pendiente: "Pendiente", desactivado: "Desactivada" };

let rolesInfo = null;        // respuesta de /roles/permisos
let usuariosDatos = [];
let editando = null;         // cuenta abierta en el editor (null = nueva)
let accionPendiente = null;  // acción que espera confirmación en el editor

// ---------- Utilidades ----------
function crear(etiqueta, clase, texto) {
    const elemento = document.createElement(etiqueta);
    if (clase) elemento.className = clase;
    if (texto !== undefined && texto !== null) elemento.textContent = texto;
    return elemento;
}

function icono(clase) {
    const i = crear("i", "bi " + clase);
    i.setAttribute("aria-hidden", "true");
    return i;
}

function iniciales(nombre) {
    return String(nombre || "?").trim().split(/\s+/).slice(0, 2)
        .map(parte => parte.charAt(0).toLocaleUpperCase("es")).join("") || "?";
}

const etiquetaRol = rol => (rolesInfo?.roles.find(r => r.rol === rol) || {}).etiqueta || rol || "Usuario";

function estadoDe(u) {
    if (u.desactivado) return "desactivado";
    return u.activo ? "activo" : "pendiente";
}

async function llamar(ruta, opciones = {}) {
    let respuesta;
    try {
        respuesta = await fetch(API + ruta, {
            ...opciones,
            headers: { "Content-Type": "application/json" },
            cache: "no-store"
        });
    } catch {
        mostrarToast("No se pudo conectar con el servidor", "error");
        return null;
    }
    if (respuesta.status === 401) {
        midasCerrarSesion();
        sessionStorage.removeItem("usuario");
        window.location.replace("../auth/login.html");
        return null;
    }
    return respuesta;
}

async function leerJson(respuesta) {
    return respuesta.json().catch(() => ({}));
}

// ---------- Volver ----------
if (!puedeMidas("panel.ver")) {
    document.getElementById("btnVolver").href = "../resumen/inicio.html";
    document.getElementById("btnVolverTexto").textContent = "Volver al resumen";
}

// ---------- Pestañas ----------
const PESTANAS = { cuentas: ["tabCuentas", "seccionCuentas"], roles: ["tabRoles", "seccionRoles"] };

function mostrarPestana(nombre) {
    if (nombre === "cuentas" && !puedeCuentas) nombre = "roles";
    Object.entries(PESTANAS).forEach(([clave, [idTab, idSeccion]]) => {
        const tab = document.getElementById(idTab);
        const seccion = document.getElementById(idSeccion);
        if (!tab || !seccion) return;
        const activa = clave === nombre;
        tab.setAttribute("aria-selected", String(activa));
        seccion.hidden = !activa;
    });
    history.replaceState(null, "", "#" + nombre);
    if (nombre === "roles") requestAnimationFrame(() => { ajustarAltoPermisos(); bajarARoles(); });
}

// Roles y permisos se ve completo al entrar: la página baja hasta las pestañas
// y la tabla ocupa justo el alto que queda (con su encabezado fijo y desplazamiento propio si no cabe)
const pestanasUsuarios = document.querySelector(".vista-usuarios > .pestanas");

function bajarARoles() {
    const arriba = pestanasUsuarios.getBoundingClientRect().top + window.scrollY - 12;
    window.scrollTo({ top: Math.max(0, arriba), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

const NIVELES_PERMISOS = ["", "permisos-denso", "permisos-denso permisos-denso-2", "permisos-denso permisos-denso-2 permisos-denso-3"];
const CLASES_PERMISOS = ["permisos-denso", "permisos-denso-2", "permisos-denso-3"];

// La tabla cabe completa en la pantalla, sin desplazamiento propio: se prueba del nivel más holgado al más
// compacto hasta que quepa, y lo que sobra se reparte entre las filas para llegar justo al borde de abajo
function ajustarAltoPermisos() {
    const vista = document.querySelector(".vista-usuarios");
    const panel = document.querySelector(".permisos-panel");
    const filas = () => [...document.querySelectorAll("#tablaPermisos > tr")];
    vista.classList.remove(...CLASES_PERMISOS);
    filas().forEach(f => { f.style.height = ""; });
    if (!panel || document.getElementById("seccionRoles").hidden) return;
    if (window.innerWidth < 768 || window.innerHeight < 480) return;

    const barra = document.getElementById("barraCambiosPermisos");
    const reservaBarra = barra && !barra.hidden ? barra.offsetHeight + 12 : 0;
    // Con las pestañas arriba (a 12 px del borde), esto es lo que queda para todo lo que va debajo de ellas
    const libre = () => window.innerHeight - 12 - reservaBarra - 8;
    const ocupa = () => panel.getBoundingClientRect().bottom - pestanasUsuarios.getBoundingClientRect().top;

    for (const nivel of NIVELES_PERMISOS) {
        vista.classList.remove(...CLASES_PERMISOS);
        if (nivel) vista.classList.add(...nivel.split(" "));
        if (ocupa() <= libre()) break;
    }
    const sobra = libre() - ocupa();
    const lista = filas();
    if (sobra > 0 && lista.length) {
        const extra = Math.min(14, Math.floor(sobra / lista.length));
        if (extra > 0) lista.forEach(f => { f.style.height = Math.floor(f.getBoundingClientRect().height + extra) + "px"; });
    }
}
window.addEventListener("resize", ajustarAltoPermisos);

document.getElementById("tabCuentas")?.addEventListener("click", () => mostrarPestana("cuentas"));
document.getElementById("tabRoles").addEventListener("click", () => mostrarPestana("roles"));
document.querySelectorAll("[data-ir-roles]").forEach(b => b.addEventListener("click", () => mostrarPestana("roles")));

// ---------- Roles: datos compartidos ----------
function permisosDe(rol, fuente = rolesInfo?.asignados) {
    return new Set((fuente && fuente[rol]) || []);
}

const totalPermisos = () => rolesInfo.catalogo.reduce((n, m) => n + m.permisos.length, 0);

async function cargarRoles() {
    const respuesta = await llamar("/roles/permisos");
    if (!respuesta) return false;
    if (!respuesta.ok) {
        mostrarToast((await leerJson(respuesta)).mensaje || "No se pudieron cargar los roles", "error");
        return false;
    }
    rolesInfo = await respuesta.json();
    borrador = clonarAsignados(rolesInfo.asignados);
    pintarMatriz();
    if (!document.getElementById("seccionRoles").hidden) requestAnimationFrame(() => { ajustarAltoPermisos(); bajarARoles(); });
    if (!document.getElementById("editorUsuario").hidden) pintarOpcionesRol();
    return true;
}

// =====================================================================
// CUENTAS
// =====================================================================
function actualizarIndicadores() {
    const cuenta = estado => usuariosDatos.filter(u => estadoDe(u) === estado).length;
    const formato = n => n.toLocaleString("es-CO");
    document.getElementById("usuariosTotal").textContent = formato(usuariosDatos.length);
    document.getElementById("usuariosActivos").textContent = formato(cuenta("activo"));
    document.getElementById("usuariosPendientes").textContent = formato(cuenta("pendiente"));
    document.getElementById("usuariosDesactivados").textContent = formato(cuenta("desactivado"));
    const contador = document.getElementById("contadorPendientes");
    contador.textContent = cuenta("pendiente");
    contador.hidden = cuenta("pendiente") === 0;
}

function etiquetaRolCuenta(rol) {
    const chip = crear("span", "usuario-rol");
    chip.dataset.rol = rol || "usuario";
    chip.append(icono(ICONO_ROL[rol] || "bi-person"), document.createTextNode(etiquetaRol(rol)));
    return chip;
}

function etiquetaEstado(u) {
    const estado = estadoDe(u);
    const chip = crear("span", "usuario-estado", ETIQUETA_ESTADO[estado]);
    chip.dataset.estado = estado;
    return chip;
}

// Quien no es Admin Super no puede tocar cuentas Admin Super
const cuentaProtegida = u => u && u.rol === "admin_super" && !esSuper;

function pintarUsuarios() {
    const cuerpo = document.getElementById("tablaUsuarios");
    const busqueda = document.getElementById("buscarUsuario").value.trim().toLocaleLowerCase("es");
    const estado = document.getElementById("filtroEstadoUsuario").value;
    const rol = document.getElementById("filtroRolUsuario").value;
    const filtrados = usuariosDatos.filter(u =>
        (!busqueda || [u.nombre, u.email, etiquetaRol(u.rol), u.id].join(" ").toLocaleLowerCase("es").includes(busqueda)) &&
        (estado === "todos" || estadoDe(u) === estado) &&
        (rol === "todos" || u.rol === rol));

    if (!filtrados.length) {
        const fila = crear("tr");
        const celda = crear("td", "text-body-secondary py-4 text-center",
            usuariosDatos.length ? "Ninguna cuenta coincide con la búsqueda." : "Todavía no hay cuentas.");
        celda.colSpan = 4;
        fila.append(celda);
        cuerpo.replaceChildren(fila);
        return;
    }

    cuerpo.replaceChildren(...filtrados.map(u => {
        const fila = crear("tr", "usuario-fila");
        fila.dataset.id = u.id;
        if (editando && editando.id === u.id) fila.setAttribute("aria-current", "true");

        const cuenta = crear("div", "usuario-cuenta");
        const avatar = crear("span", "usuario-avatar", iniciales(u.nombre));
        avatar.setAttribute("aria-hidden", "true");
        const datos = crear("span");
        const nombre = crear("span", "usuario-cuenta-nombre", u.nombre || "Sin nombre");
        if (String(u.id) === String(usuario.id)) nombre.append(crear("span", "usuario-tu", "Tú"));
        datos.append(nombre, crear("span", "usuario-cuenta-email", u.email || "Sin correo"));
        cuenta.append(avatar, datos);

        const celdaCuenta = crear("td"); celdaCuenta.dataset.etiqueta = "Cuenta"; celdaCuenta.append(cuenta);
        const celdaRol = crear("td"); celdaRol.dataset.etiqueta = "Rol"; celdaRol.append(etiquetaRolCuenta(u.rol));
        const celdaEstado = crear("td"); celdaEstado.dataset.etiqueta = "Estado"; celdaEstado.append(etiquetaEstado(u));

        const acciones = crear("div", "usuario-acciones");
        if (estadoDe(u) === "pendiente" && !cuentaProtegida(u)) {
            const activar = crear("button", "btn btn-sm btn-success");
            activar.type = "button";
            activar.append(icono("bi-check2-circle me-1"), document.createTextNode("Activar"));
            activar.addEventListener("click", evento => { evento.stopPropagation(); cambiarEstadoCuenta(u, "activar"); });
            acciones.append(activar);
        }
        const abrir = crear("button", "btn btn-sm btn-outline-info");
        abrir.type = "button";
        const soloVer = cuentaProtegida(u);
        abrir.append(icono((soloVer ? "bi-eye" : "bi-pencil") + " me-1"), document.createTextNode(soloVer ? "Ver" : "Editar"));
        abrir.setAttribute("aria-label", (soloVer ? "Ver " : "Editar ") + (u.nombre || u.email));
        abrir.addEventListener("click", evento => { evento.stopPropagation(); abrirEditor(u); });
        acciones.append(abrir);
        const celdaAcciones = crear("td", "text-end"); celdaAcciones.append(acciones);

        fila.append(celdaCuenta, celdaRol, celdaEstado, celdaAcciones);
        fila.addEventListener("click", () => abrirEditor(u));
        return fila;
    }));
}

async function cargarUsuarios() {
    const respuesta = await llamar("/usuarios");
    if (!respuesta) return;
    if (!respuesta.ok) {
        mostrarToast((await leerJson(respuesta)).mensaje || "No se pudieron cargar las cuentas", "error");
        return;
    }
    usuariosDatos = await respuesta.json();
    actualizarIndicadores();
    pintarUsuarios();
    // Si la cuenta abierta cambió (por ejemplo, la activaron), el editor muestra su estado nuevo
    if (editando) {
        const actual = usuariosDatos.find(u => u.id === editando.id);
        if (actual) { editando = actual; pintarZonaEstado(); pintarCabeceraEditor(); }
        else cerrarEditor();
    }
}

["buscarUsuario", "filtroEstadoUsuario", "filtroRolUsuario"].forEach(id => {
    const control = document.getElementById(id);
    control?.addEventListener(control.tagName === "SELECT" ? "change" : "input", pintarUsuarios);
});

// ---------- Editor lateral ----------
const editor = document.getElementById("editorUsuario");
const fondoEditor = document.getElementById("fondoEditorUsuario");
let focoAntesDelEditor = null;

function rolElegido() {
    const marcado = document.querySelector('input[name="rolCuenta"]:checked');
    return marcado ? marcado.value : "usuario";
}

function pintarCabeceraEditor() {
    const avatar = document.getElementById("editorAvatar");
    const estado = document.getElementById("editorEstado");
    if (editando) {
        avatar.replaceChildren(document.createTextNode(iniciales(editando.nombre)));
        document.getElementById("tituloEditorUsuario").textContent = editando.nombre || "Cuenta";
        document.getElementById("subtituloEditorUsuario").textContent = editando.email + " · ID " + editando.id;
        const e = estadoDe(editando);
        estado.textContent = ETIQUETA_ESTADO[e];
        estado.dataset.estado = e;
        estado.hidden = false;
    } else {
        avatar.replaceChildren(icono("bi-person-plus"));
        document.getElementById("tituloEditorUsuario").textContent = "Crear usuario";
        document.getElementById("subtituloEditorUsuario").textContent = "La cuenta queda activa al crearla.";
        estado.hidden = true;
    }
}

function pintarOpcionesRol(rolActual = rolElegido()) {
    const contenedor = document.getElementById("opcionesRol");
    const aviso = document.getElementById("avisoRolBloqueado");
    const esPropia = editando && String(editando.id) === String(usuario.id);
    const protegida = cuentaProtegida(editando);
    aviso.hidden = true;
    if (esPropia) { aviso.hidden = false; aviso.textContent = "Por seguridad, no puedes cambiar tu propio rol."; }
    else if (protegida) { aviso.hidden = false; aviso.textContent = "Solo un Admin Super puede cambiar una cuenta Admin Super."; }

    if (!rolesInfo) { contenedor.replaceChildren(crear("div", "nota", "Cargando roles…")); return; }
    const total = totalPermisos();
    contenedor.replaceChildren(...rolesInfo.roles.map(r => {
        const opcion = crear("label", "rol-opcion");
        opcion.dataset.rol = r.rol;
        const radio = crear("input");
        radio.type = "radio";
        radio.name = "rolCuenta";
        radio.value = r.rol;
        radio.checked = r.rol === rolActual;
        // Nadie da el rol Admin Super salvo otro Admin Super; nadie cambia su propio rol
        radio.disabled = esPropia || protegida || (r.rol === "admin_super" && !esSuper);
        radio.addEventListener("change", pintarPermisosRol);
        const cantidad = permisosDe(r.rol).size;
        const cuerpo = crear("span", "rol-opcion-cuerpo");
        const titulo = crear("span", "rol-opcion-titulo");
        titulo.append(icono(ICONO_ROL[r.rol] || "bi-person"), document.createTextNode(r.etiqueta));
        if (r.protegido) titulo.append(icono("bi-lock-fill rol-opcion-candado"));
        cuerpo.append(titulo, crear("span", "rol-opcion-descripcion", r.descripcion),
            crear("span", "rol-opcion-cuenta", cantidad + " de " + total + " permisos"));
        const marca = crear("span", "rol-opcion-marca");
        marca.append(icono("bi-check-lg"));
        if (radio.disabled && !radio.checked) {
            opcion.classList.add("bloqueada");
            opcion.title = r.rol === "admin_super" && !esSuper ? "Solo un Admin Super puede dar este rol" : "No se puede cambiar";
        }
        opcion.append(radio, cuerpo, marca);
        return opcion;
    }));
    pintarPermisosRol();
}

// Lista explícita de lo que podrá hacer (✓) y lo que no (✕) con el rol elegido
function pintarPermisosRol() {
    const lista = document.getElementById("listaPermisosRol");
    if (!rolesInfo) { lista.replaceChildren(); return; }
    const rol = rolElegido();
    const tiene = permisosDe(rol);
    let si = 0;
    lista.replaceChildren(...rolesInfo.catalogo.map(modulo => {
        const item = crear("li", "rol-permisos-modulo");
        const titulo = crear("span", "rol-permisos-titulo");
        titulo.append(icono(modulo.icono || "bi-dot"), document.createTextNode(modulo.modulo));
        const sub = crear("ul");
        modulo.permisos.forEach(p => {
            const permitido = tiene.has(p.clave);
            if (permitido) si++;
            const li = crear("li", permitido ? "permitido" : "denegado");
            li.append(icono(permitido ? "bi-check-circle-fill" : "bi-x-circle"), document.createTextNode(p.texto));
            li.setAttribute("aria-label", (permitido ? "Puede: " : "No puede: ") + p.texto);
            sub.append(li);
        });
        item.append(titulo, sub);
        return item;
    }));
    document.getElementById("resumenPermisosRol").textContent =
        "Lo que podrá hacer como " + etiquetaRol(rol) + " (" + si + " de " + totalPermisos() + " permisos)";
}

function pintarZonaEstado() {
    const zona = document.getElementById("zonaEstadoCuenta");
    const acciones = document.getElementById("accionesCuenta");
    const texto = document.getElementById("textoZonaCuenta");
    ocultarConfirmacion();
    if (!editando || cuentaProtegida(editando)) { zona.hidden = true; return; }
    const propia = String(editando.id) === String(usuario.id);
    const estado = estadoDe(editando);
    const botones = [];
    const agregar = (etiqueta, clase, iconoClase, accion) => {
        const b = crear("button", "btn btn-sm " + clase);
        b.type = "button";
        b.append(icono(iconoClase + " me-1"), document.createTextNode(etiqueta));
        b.addEventListener("click", accion);
        botones.push(b);
    };
    if (estado === "pendiente") {
        texto.textContent = "Esta persona se registró y espera aprobación. Al activarla podrá ingresar con el rol elegido.";
        agregar("Activar cuenta", "btn-success", "bi-check2-circle", () => cambiarEstadoCuenta(editando, "activar"));
        if (puedeEliminar) agregar("Rechazar solicitud", "btn-outline-danger", "bi-x-circle", () => pedirConfirmacion("rechazar"));
    } else if (estado === "desactivado") {
        texto.textContent = "La cuenta está desactivada: no puede ingresar hasta que la reactives.";
        agregar("Reactivar cuenta", "btn-outline-success", "bi-person-check", () => cambiarEstadoCuenta(editando, "activar"));
        if (puedeEliminar) agregar("Eliminar cuenta", "btn-outline-danger", "bi-trash3", () => pedirConfirmacion("eliminar"));
    } else if (propia) {
        texto.textContent = "Es tu cuenta: no puedes desactivarla ni eliminarla.";
    } else {
        texto.textContent = "La cuenta está activa y puede ingresar.";
        agregar("Desactivar cuenta", "btn-outline-warning", "bi-person-dash", () => pedirConfirmacion("desactivar"));
        if (puedeEliminar) agregar("Eliminar cuenta", "btn-outline-danger", "bi-trash3", () => pedirConfirmacion("eliminar"));
    }
    acciones.replaceChildren(...botones);
    zona.hidden = false;
}

const CONFIRMACIONES = {
    desactivar: { texto: u => "¿Desactivar la cuenta de " + u.email + "? No podrá ingresar hasta que la reactives.", boton: "Desactivar" },
    eliminar: { texto: u => "¿Eliminar la cuenta de " + u.email + "? Esta acción no se puede deshacer.", boton: "Eliminar" },
    rechazar: { texto: u => "¿Rechazar la solicitud de " + u.email + "? Se borrará su registro.", boton: "Rechazar" }
};

function pedirConfirmacion(accion) {
    accionPendiente = accion;
    document.getElementById("textoConfirmacion").textContent = CONFIRMACIONES[accion].texto(editando);
    document.getElementById("btnSiConfirmar").textContent = CONFIRMACIONES[accion].boton;
    document.getElementById("accionesCuenta").hidden = true;
    document.getElementById("confirmacionCuenta").hidden = false;
    document.getElementById("btnNoConfirmar").focus();
}

function ocultarConfirmacion() {
    accionPendiente = null;
    document.getElementById("confirmacionCuenta").hidden = true;
    document.getElementById("accionesCuenta").hidden = false;
}

document.getElementById("btnNoConfirmar").addEventListener("click", ocultarConfirmacion);
document.getElementById("btnSiConfirmar").addEventListener("click", () => {
    const accion = accionPendiente;
    if (!accion || !editando) return;
    if (accion === "desactivar") cambiarEstadoCuenta(editando, "desactivar");
    else eliminarCuenta(editando, accion === "rechazar");
});

function abrirEditor(u) {
    editando = u || null;
    const protegida = cuentaProtegida(editando);
    document.getElementById("usNombre").value = u ? u.nombre || "" : "";
    document.getElementById("usEmail").value = u ? u.email || "" : "";
    document.getElementById("usPassword").value = "";
    document.getElementById("usPassword").type = "password";
    document.getElementById("etiquetaPasswordOpcional").textContent = u ? "(opcional)" : "";
    document.getElementById("ayudaPassword").textContent = u
        ? "Déjala vacía para conservar la contraseña actual. Si la cambias, usa al menos 8 caracteres."
        : "Mínimo 8 caracteres.";
    ["usNombre", "usEmail", "usPassword", "btnGuardarUsuario"].forEach(id => { document.getElementById(id).disabled = protegida; });

    const guardar = document.getElementById("btnGuardarUsuario");
    guardar.replaceChildren(icono((u ? "bi-check2" : "bi-person-plus") + " me-1"), document.createTextNode(u ? "Guardar cambios" : "Crear usuario"));

    pintarCabeceraEditor();
    pintarOpcionesRol(u ? u.rol : "usuario");
    pintarZonaEstado();
    if (editor.hidden) focoAntesDelEditor = document.activeElement;
    editor.hidden = false;
    fondoEditor.hidden = false;
    document.body.classList.add("editor-abierto");
    document.querySelector(".usuario-editor-cuerpo").scrollTop = 0;
    document.querySelectorAll(".usuario-fila").forEach(f => f.toggleAttribute("aria-current", !!u && f.dataset.id === String(u.id)));
    (protegida ? document.getElementById("btnCerrarEditor") : document.getElementById("usNombre")).focus({ preventScroll: true });
}

function cerrarEditor() {
    editando = null;
    editor.hidden = true;
    fondoEditor.hidden = true;
    document.body.classList.remove("editor-abierto");
    document.querySelectorAll(".usuario-fila[aria-current]").forEach(f => f.removeAttribute("aria-current"));
    if (focoAntesDelEditor && document.contains(focoAntesDelEditor)) focoAntesDelEditor.focus({ preventScroll: true });
    focoAntesDelEditor = null;
}

document.getElementById("btnNuevoUsuario")?.addEventListener("click", () => abrirEditor(null));
document.getElementById("btnCerrarEditor").addEventListener("click", cerrarEditor);
document.getElementById("btnCancelarUsuario").addEventListener("click", cerrarEditor);
fondoEditor.addEventListener("click", cerrarEditor);
document.addEventListener("keydown", evento => {
    if (editor.hidden) return;
    if (evento.key === "Escape") { cerrarEditor(); return; }
    // Con el editor abierto, Tab recorre solo sus controles
    if (evento.key === "Tab") {
        const controles = [...editor.querySelectorAll("button, input, select, textarea, summary, [tabindex]:not([tabindex='-1'])")]
            .filter(c => !c.disabled && c.offsetParent !== null);
        if (!controles.length) return;
        const primero = controles[0], ultimo = controles[controles.length - 1];
        if (evento.shiftKey && document.activeElement === primero) { evento.preventDefault(); ultimo.focus(); }
        else if (!evento.shiftKey && document.activeElement === ultimo) { evento.preventDefault(); primero.focus(); }
        else if (!editor.contains(document.activeElement)) { evento.preventDefault(); primero.focus(); }
    }
});
document.getElementById("btnVerClave").addEventListener("click", function () {
    const campo = document.getElementById("usPassword");
    const ver = campo.type === "password";
    campo.type = ver ? "text" : "password";
    this.setAttribute("aria-label", ver ? "Ocultar contraseña" : "Mostrar contraseña");
    this.title = ver ? "Ocultar" : "Mostrar";
    this.querySelector("i").className = "bi " + (ver ? "bi-eye-slash" : "bi-eye");
});

document.getElementById("formUsuario").addEventListener("submit", async evento => {
    evento.preventDefault();
    const cuerpo = {
        nombre: document.getElementById("usNombre").value.trim(),
        email: document.getElementById("usEmail").value.trim(),
        rol: rolElegido()
    };
    if (!cuerpo.nombre) { mostrarToast("Escribe el nombre de la persona", "error"); document.getElementById("usNombre").focus(); return; }
    if (!cuerpo.email.toLowerCase().endsWith("@sonda.com")) {
        mostrarToast("El correo debe ser corporativo (@sonda.com)", "error");
        document.getElementById("usEmail").focus();
        return;
    }
    const password = document.getElementById("usPassword").value;
    if (!editando || password !== "") {
        if (password.length < 8) { mostrarToast("La contraseña debe tener al menos 8 caracteres", "error"); document.getElementById("usPassword").focus(); return; }
        cuerpo.password = password;
    }

    const boton = document.getElementById("btnGuardarUsuario");
    boton.disabled = true;
    const respuesta = await llamar(editando ? "/usuarios/" + editando.id : "/usuarios", {
        method: editando ? "PUT" : "POST",
        body: JSON.stringify(cuerpo)
    });
    boton.disabled = false;
    if (!respuesta) return;
    const datos = await leerJson(respuesta);
    if (!respuesta.ok) {
        mostrarToast(datos.mensaje || "No se pudo guardar la cuenta", "error");
        return;
    }
    if (editando && String(datos.id) === String(usuario.id)) {
        usuario.nombre = datos.nombre;
        sessionStorage.setItem("usuario", JSON.stringify(usuario));
    }
    mostrarToast(editando ? "Cambios guardados" : "Cuenta " + datos.email + " creada", "exito");
    cerrarEditor();
    await cargarUsuarios();
    cargarRoles(); // los contadores de cuentas activas por rol pueden cambiar
});

async function cambiarEstadoCuenta(u, accion) {
    const respuesta = await llamar("/usuarios/" + u.id + "/" + accion, { method: "PATCH" });
    if (!respuesta) return;
    if (!respuesta.ok) {
        mostrarToast((await leerJson(respuesta)).mensaje || "No se pudo cambiar la cuenta", "error");
        return;
    }
    mostrarToast(accion === "activar" ? "Cuenta activada" : "Cuenta desactivada", accion === "activar" ? "exito" : "aviso");
    await cargarUsuarios();
    cargarRoles();
}

async function eliminarCuenta(u, esSolicitud) {
    const respuesta = await llamar("/usuarios/" + u.id, { method: "DELETE" });
    if (!respuesta) return;
    if (!respuesta.ok) {
        mostrarToast((await leerJson(respuesta)).mensaje || "No se pudo eliminar la cuenta", "error");
        return;
    }
    mostrarToast(esSolicitud ? "Solicitud rechazada" : "Cuenta eliminada", "exito");
    cerrarEditor();
    await cargarUsuarios();
    cargarRoles();
}

// =====================================================================
// ROLES Y PERMISOS (matriz)
// =====================================================================
let borrador = null; // { rol: [claves] } con los cambios sin guardar

const clonarAsignados = asignados => Object.fromEntries(Object.entries(asignados).map(([rol, lista]) => [rol, [...lista]]));

function estadoCelda(rol, permiso) {
    if (rol.rol === "admin_super") return { bloqueada: true, motivo: "Admin Super siempre tiene todos los permisos" };
    if (permiso.fijo) return { bloqueada: true, motivo: "Todos los roles lo tienen" };
    if (permiso.soloSuper) return { bloqueada: true, motivo: "Solo Admin Super puede tenerlo" };
    if (!rolesInfo.puede_editar) return { bloqueada: true, motivo: "Tu rol no puede cambiar permisos", soloLectura: true };
    return { bloqueada: false };
}

function cambiosPendientes() {
    if (!rolesInfo || !borrador) return 0;
    return rolesInfo.roles.reduce((n, r) => {
        const antes = permisosDe(r.rol);
        const ahora = permisosDe(r.rol, borrador);
        return n + [...rolesInfo.catalogo.flatMap(m => m.permisos)].filter(p => antes.has(p.clave) !== ahora.has(p.clave)).length;
    }, 0);
}

function pintarBarraCambios() {
    const n = cambiosPendientes();
    const barra = document.getElementById("barraCambiosPermisos");
    const cambia = barra.hidden !== (n === 0);
    barra.hidden = n === 0;
    if (cambia) ajustarAltoPermisos();
    document.getElementById("textoCambiosPermisos").textContent =
        n === 1 ? "1 cambio sin guardar" : n + " cambios sin guardar";
    document.getElementById("btnRestablecerPermisos").hidden = !rolesInfo?.puede_editar;
}

function pintarMatriz() {
    if (!rolesInfo) return;
    document.getElementById("avisoSoloLectura").hidden = rolesInfo.puede_editar;
    const total = totalPermisos();

    // Cabecera: un rol por columna, con cuántas cuentas activas tiene y cuántos permisos
    const filaCabecera = crear("tr");
    filaCabecera.append(crear("th", "permisos-col-modulo", "Módulo"), crear("th", "permisos-col-permiso", "Permiso"));
    rolesInfo.roles.forEach(r => {
        const th = crear("th", "permisos-col-rol");
        th.scope = "col";
        th.dataset.rol = r.rol;
        const nombre = crear("span", "permisos-rol-nombre");
        nombre.append(icono(ICONO_ROL[r.rol] || "bi-person"), document.createTextNode(r.etiqueta));
        if (r.protegido) nombre.append(icono("bi-lock-fill permisos-candado"));
        th.append(nombre,
            crear("span", "permisos-rol-activos", r.activos + " activo(s)"),
            crear("span", "permisos-rol-cuenta", permisosDe(r.rol, borrador).size + "/" + total + " permisos"));
        th.title = r.descripcion;
        filaCabecera.append(th);
    });
    document.getElementById("cabeceraPermisos").replaceChildren(filaCabecera);

    // Cuerpo: módulos con sus permisos, filtrados por la búsqueda
    const busqueda = document.getElementById("buscarPermiso").value.trim().toLocaleLowerCase("es");
    const filas = [];
    rolesInfo.catalogo.forEach(modulo => {
        const coincideModulo = modulo.modulo.toLocaleLowerCase("es").includes(busqueda);
        const permisos = modulo.permisos.filter(p => !busqueda || coincideModulo || p.texto.toLocaleLowerCase("es").includes(busqueda) || p.clave.includes(busqueda));
        permisos.forEach((permiso, i) => {
            const fila = crear("tr");
            if (i === 0) {
                fila.classList.add("permisos-inicio-modulo");
                const celdaModulo = crear("th", "permisos-modulo");
                celdaModulo.scope = "rowgroup";
                celdaModulo.rowSpan = permisos.length;
                celdaModulo.append(icono(modulo.icono || "bi-dot"), document.createTextNode(modulo.modulo));
                fila.append(celdaModulo);
            }
            const celdaPermiso = crear("td", "permisos-texto");
            celdaPermiso.append(crear("span", "", permiso.texto));
            if (permiso.fijo) celdaPermiso.append(crear("span", "permiso-insignia", "Todos"));
            if (permiso.soloSuper) celdaPermiso.append(crear("span", "permiso-insignia dorada", "Solo Admin Super"));
            fila.append(celdaPermiso);

            rolesInfo.roles.forEach(r => {
                const celda = crear("td", "permisos-celda");
                celda.dataset.rol = r.rol;
                const estado = estadoCelda(r, permiso);
                const marcado = permisosDe(r.rol, borrador).has(permiso.clave);
                const cambiado = marcado !== permisosDe(r.rol).has(permiso.clave);
                const casilla = crear("input", "form-check-input permiso-casilla");
                casilla.type = "checkbox";
                casilla.checked = marcado;
                casilla.disabled = estado.bloqueada;
                casilla.setAttribute("aria-label", r.etiqueta + ": " + permiso.texto);
                if (estado.bloqueada) celda.title = estado.motivo;
                celda.classList.toggle("cambiado", cambiado);
                celda.classList.toggle("bloqueada", estado.bloqueada && !estado.soloLectura);
                // Se actualiza en su lugar (sin volver a pintar la tabla) para no perder el foco del teclado
                casilla.addEventListener("change", () => {
                    const lista = new Set(borrador[r.rol] || []);
                    if (casilla.checked) lista.add(permiso.clave); else lista.delete(permiso.clave);
                    borrador[r.rol] = [...lista];
                    celda.classList.toggle("cambiado", casilla.checked !== permisosDe(r.rol).has(permiso.clave));
                    const cuenta = document.querySelector('.permisos-col-rol[data-rol="' + r.rol + '"] .permisos-rol-cuenta');
                    if (cuenta) cuenta.textContent = lista.size + "/" + total + " permisos";
                    pintarBarraCambios();
                });
                celda.append(casilla);
                if (estado.bloqueada && !estado.soloLectura) celda.append(icono("bi-lock-fill permisos-celda-candado"));
                fila.append(celda);
            });
            filas.push(fila);
        });
    });
    if (!filas.length) {
        const fila = crear("tr");
        const celda = crear("td", "text-body-secondary py-4 text-center", "Ningún permiso coincide con la búsqueda.");
        celda.colSpan = 2 + rolesInfo.roles.length;
        fila.append(celda);
        filas.push(fila);
    }
    document.getElementById("tablaPermisos").replaceChildren(...filas);
    pintarBarraCambios();
    if (!document.getElementById("seccionRoles").hidden) requestAnimationFrame(ajustarAltoPermisos);
}

document.getElementById("buscarPermiso").addEventListener("input", pintarMatriz);

document.getElementById("btnDescartarPermisos").addEventListener("click", () => {
    borrador = clonarAsignados(rolesInfo.asignados);
    pintarMatriz();
});

document.getElementById("btnRestablecerPermisos").addEventListener("click", () => {
    // Los valores de fábrica quedan como cambios sin guardar: hay que pulsar Guardar para aplicarlos
    rolesInfo.roles.forEach(r => {
        if (r.rol === "admin_super") return;
        borrador[r.rol] = rolesInfo.catalogo.flatMap(m => m.permisos)
            .filter(p => p.fijo || (p.porDefecto || []).includes(r.rol)).map(p => p.clave);
    });
    pintarMatriz();
    if (cambiosPendientes()) mostrarToast("Valores de fábrica cargados. Revisa y pulsa Guardar cambios para aplicarlos.", "aviso");
    else mostrarToast("Los permisos ya están en los valores de fábrica", "aviso");
});

document.getElementById("btnGuardarPermisos").addEventListener("click", async function () {
    this.disabled = true;
    const asignados = Object.fromEntries(rolesInfo.roles.filter(r => r.rol !== "admin_super").map(r => [r.rol, borrador[r.rol] || []]));
    const respuesta = await llamar("/roles/permisos", { method: "PUT", body: JSON.stringify({ asignados }) });
    this.disabled = false;
    if (!respuesta) return;
    const datos = await leerJson(respuesta);
    if (!respuesta.ok) {
        mostrarToast(datos.mensaje || "No se pudieron guardar los permisos", "error");
        return;
    }
    rolesInfo.asignados = datos.asignados;
    borrador = clonarAsignados(datos.asignados);
    pintarMatriz();
    if (!editor.hidden) pintarOpcionesRol();
    mostrarToast("Permisos guardados", "exito");
});

window.addEventListener("beforeunload", evento => {
    if (cambiosPendientes()) { evento.preventDefault(); evento.returnValue = ""; }
});

// ---------- Vigilar la sesión: si cambian tu rol o sus permisos, la página se ajusta ----------
async function revisarSesion() {
    const respuesta = await llamar("/yo");
    if (!respuesta || !respuesta.ok) return;
    const actual = await respuesta.json();
    const mismos = actual.rol === usuario.rol &&
        JSON.stringify([...(actual.permisos || [])].sort()) === JSON.stringify([...(usuario.permisos || [])].sort());
    if (mismos) return;
    sessionStorage.setItem("usuario", JSON.stringify({ id: actual.id, nombre: actual.nombre, rol: actual.rol, permisos: actual.permisos }));
    if (!cambiosPendientes()) window.location.reload();
}
setInterval(() => { if (!document.hidden) revisarSesion(); }, 30000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) revisarSesion(); });

// ---------- Inicio ----------
mostrarPestana(window.location.hash === "#roles" ? "roles" : "cuentas");
cargarRoles().then(() => { if (puedeCuentas) cargarUsuarios(); });
revisarSesion();
