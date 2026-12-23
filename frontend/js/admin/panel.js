const API = window.MIDAS_API || "http://localhost:3000";

const token = sessionStorage.getItem("token");
const usuario = JSON.parse(sessionStorage.getItem("usuario")) || {};
const perfilDesdeResumen = new URLSearchParams(window.location.search).get("volver") === "resumen";
const transicionAdmin = document.documentElement.classList.contains("transicion-admin-entrada");
const duracionTransicionAdminMs = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 120 : 650;
let salidaEnCurso = false;
let temporizadorTransicionAdmin;
let transicionAdminTiempoCumplido = !transicionAdmin;

// Lo que se muestra depende de los permisos del rol (Usuarios > Roles y permisos); el servidor los vuelve a revisar
const puede = (...claves) => puedeMidas(...claves);
const puedeVerPanel = puede("panel.ver");
const ETIQUETA_ROL = { admin_super: "Admin Super", admin: "Admin", usuario: "Usuario" };

// 1. Sin sesión, de vuelta al login
function irAlLogin() {
    // replace: sustituye esta página en el historial, así "Atrás" no vuelve al panel
    window.location.replace("../auth/login.html");
}

// Evita mostrar el panel antes de comprobar la sesión; la transición revela el contenido suavemente.
document.body.hidden = !transicionAdmin;

if (!token) {
    irAlLogin();
}

if (transicionAdmin) {
    temporizadorTransicionAdmin = window.setTimeout(() => {
        transicionAdminTiempoCumplido = true;
        revelarPanelAdmin();
    }, duracionTransicionAdminMs);
}

function revelarPanelAdmin() {
    document.body.hidden = false;
    if (!transicionAdmin || !transicionAdminTiempoCumplido ||
        document.documentElement.classList.contains("transicion-admin-listo")) return;

    document.documentElement.classList.add("transicion-admin-listo", "transicion-admin-desvanecer");
    temporizadorTransicionAdmin = window.setTimeout(() => {
        document.documentElement.classList.remove(
            "transicion-admin-entrada",
            "transicion-admin-listo",
            "transicion-admin-desvanecer"
        );
    }, duracionTransicionAdminMs);
}

function cerrarSesion() {
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("usuario");
    irAlLogin();
}

function mostrarTransicionSalidaAdmin(titulo, mensaje, destino, duracion = duracionTransicionAdminMs) {
    if (salidaEnCurso) return;
    salidaEnCurso = true;
    window.clearTimeout(temporizadorTransicionAdmin);
    document.documentElement.classList.remove("transicion-admin-desvanecer");
    document.getElementById("transicionAdminTitulo").textContent = titulo;
    document.getElementById("transicionAdminMensaje").textContent = mensaje;
    if (duracion < duracionTransicionAdminMs) {
        document.documentElement.classList.add("transicion-admin-rapida");
    }
    document.documentElement.classList.add("transicion-admin-entrada", "transicion-admin-navegando");
    window.setTimeout(destino, duracion);
}

function irAlResumenDesdePanel(event) {
    event.preventDefault();
    mostrarTransicionSalidaAdmin("Dirigiéndote al resumen", "Cargando tus resultados", () => {
        window.location.href = "../resumen/inicio.html";
    }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 100 : 220);
}

document.getElementById("btnVolverResumen").addEventListener("click", irAlResumenDesdePanel);

// Si el navegador muestra esta página desde su memoria (botón Atrás),
// se revisa la sesión de nuevo y, si ya no hay, se oculta todo y se manda al login
window.addEventListener("pageshow", function () {
    if (!sessionStorage.getItem("token")) {
        document.body.hidden = true;
        irAlLogin();
    }
});

// Evita revisar el rol dos veces a la vez
let revisandoRol = false;

// 2. Toda petición pasa por aquí: agrega el token y maneja la sesión vencida
async function llamar(ruta, opciones = {}) {
    let respuesta;
    try {
        respuesta = await fetch(API + ruta, {
            ...opciones,
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token
            }
        });
    } catch (error) {
        revelarPanelAdmin();
        mostrarToast("No se pudo conectar con el servidor", "error");
        return null;
    }

    if (respuesta.status === 401) {
        cerrarSesion();
        return null;
    }

    revelarPanelAdmin();

    // 403: puede que tu rol haya cambiado y esta pantalla esté desactualizada
    if (respuesta.status === 403) {
        revisarRol();
    }

    return respuesta;
}

// Mensaje de error que devuelve el servidor (o uno por defecto)
async function mensajeError(respuesta, porDefecto) {
    try {
        const datos = await respuesta.json();
        return datos.mensaje || porDefecto;
    } catch (error) {
        return porDefecto;
    }
}

// ----- Utilidades para armar las tablas (siempre con textContent: nunca interpreta HTML) -----
function celda(contenido) {
    const td = document.createElement("td");
    if (contenido instanceof Node) {
        td.append(contenido);
    } else {
        td.textContent = (contenido === null || contenido === undefined || contenido === "") ? "—" : contenido;
    }
    return td;
}

function etiqueta(texto, color) {
    const span = document.createElement("span");
    span.className = "badge text-bg-" + color;
    span.textContent = texto;
    return span;
}

function etiquetaTipoResultado(tipo) {
    return etiqueta(tipo === "global" ? "Global" : "Única", tipo === "global" ? "primary" : "secondary");
}

function codigo(texto) {
    const c = document.createElement("code");
    c.textContent = texto;
    return c;
}

function boton(texto, clase, accion) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-sm " + clase + " ms-1";
    b.textContent = texto;
    b.addEventListener("click", accion);
    return b;
}

function fecha(valor) {
    return valor ? new Date(valor).toLocaleString("es-CO", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
}

// Dibuja una tabla: "columnas" son funciones que reciben la fila y devuelven el contenido
function pintarTabla(idCuerpo, filas, columnas, acciones, hayAcciones = true) {
    const cuerpo = document.getElementById(idCuerpo);
    cuerpo.replaceChildren();

    const conAcciones = hayAcciones && typeof acciones === "function";

    if (filas.length === 0) {
        const tr = document.createElement("tr");
        const td = celda("Sin registros");
        td.colSpan = columnas.length + (conAcciones ? 1 : 0);
        td.className = "text-center text-body-secondary py-3";
        tr.append(td);
        cuerpo.append(tr);
        return;
    }

    filas.forEach((fila, i) => {
        const tr = document.createElement("tr");
        columnas.forEach(columna => tr.append(celda(columna(fila, i))));

        if (conAcciones) {
            const td = document.createElement("td");
            td.className = "text-nowrap text-end position-sticky end-0 bg-body";
            td.append(...acciones(fila));
            tr.append(td);
        }

        cuerpo.append(tr);
    });
}

// ----- Modales de Bootstrap -----
function modal(id) {
    return bootstrap.Modal.getOrCreateInstance(document.getElementById(id));
}

// Pregunta con un modal; devuelve una promesa: true si aceptó, false si canceló
function confirmar(titulo, texto, textoBoton) {
    return new Promise(resolve => {
        const el = document.getElementById("modalConfirmar");
        el.querySelector(".modal-title").textContent = titulo;
        if (texto instanceof Node) el.querySelector(".modal-body").replaceChildren(texto);
        else el.querySelector(".modal-body").textContent = texto;

        const ok = document.getElementById("btnConfirmarOk");
        ok.textContent = textoBoton || "Confirmar";
        ok.classList.toggle("admin-boton-peligro", /^(Eliminar|Desactivar|Rechazar)/.test(textoBoton || ""));

        let respondido = false;
        ok.onclick = function () {
            respondido = true;
            modal("modalConfirmar").hide();
            resolve(true);
        };
        el.addEventListener("hidden.bs.modal", function () {
            if (!respondido) resolve(false);
        }, { once: true });

        modal("modalConfirmar").show();
    });
}

// 3. Cabecera y permisos visuales (la seguridad real la dan los middlewares del backend)

// Pinta el nombre y el rol en el botón de perfil (arriba a la derecha)
function pintarQuien() {
    document.getElementById("quienNombre").textContent = usuario.nombre || "";
    document.getElementById("quienIniciales").textContent = inicialesUsuario(usuario.nombre);
    document.getElementById("quienRol").textContent = ETIQUETA_ROL[usuario.rol] || usuario.rol || "";
}
pintarQuien();

document.getElementById("btnSalir").addEventListener("click", () => {
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("usuario");
    mostrarTransicionSalidaAdmin("Cerrando sesión", "Hasta pronto", irAlLogin);
});

aplicarPermisosMidas();
if (!puedeVerPanel) {
    document.getElementById("navAdministracion").hidden = true;
    document.getElementById("encabezadoSeccion").hidden = true;
    document.getElementById("contenidoAdministracion").hidden = true;
}

// Cambiar de estado (desactivar o reactivar) y eliminar sirven para variables y métricas
const RECARGAR = {
    variables: () => cargarVariables(),
    calculos: () => cargarCalculos()
};

async function cambiarEstado(recurso, item, habilitar) {
    const verbo = habilitar ? "Reactivar" : "Desactivar";
    const ok = await confirmar(verbo, "¿" + verbo + " \"" + item.nombre + "\"?", verbo);
    if (!ok) return;

    const respuesta = await llamar("/" + recurso + "/" + item.id + (habilitar ? "/activar" : "/desactivar"), {
        method: "PATCH"
    });
    if (!respuesta) return;

    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudo cambiar el estado"), "error");
        return;
    }
    mostrarToast(habilitar ? "Reactivada" : "Desactivada", habilitar ? "exito" : "aviso");
    RECARGAR[recurso]();
}

async function eliminar(recurso, item) {
    const ok = await confirmar("Eliminar", "¿Eliminar \"" + item.nombre + "\"? Esta acción no se puede deshacer.", "Eliminar");
    if (!ok) return;

    const respuesta = await llamar("/" + recurso + "/" + item.id, { method: "DELETE" });
    if (!respuesta) return;

    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudo eliminar"), "error");
        return;
    }
    mostrarToast("Eliminada", "exito");
    RECARGAR[recurso]();
}

// 4. VARIABLES
let editandoVariableId = null;

// Los países solo se necesitan al abrir el editor de variables.
let paisesCargados = false;
let cargaPaisesEnCurso = null;

async function cargarPaises() {
    if (paisesCargados) return true;
    if (cargaPaisesEnCurso) return cargaPaisesEnCurso;

    cargaPaisesEnCurso = (async function () {
        const respuesta = await llamar("/paises");
        if (!respuesta) return false;
        if (!respuesta.ok) {
            mostrarToast(await mensajeError(respuesta, "No se pudieron cargar los países."), "error");
            return false;
        }

        const select = document.getElementById("varPais");
        (await respuesta.json()).forEach(function (p) {
            const op = document.createElement("option");
            op.value = p.codigo;
            op.textContent = p.nombre + " (" + p.codigo + ")";
            select.append(op);
        });
        paisesCargados = true;
        return true;
    })().finally(function () {
        cargaPaisesEnCurso = null;
    });

    return cargaPaisesEnCurso;
}

let variablesDatos = [];
let variablesCargadas = false;
let cargaVariablesEnCurso = null;

function elementoVariable(etiquetaHtml, clase, texto) {
    const el = document.createElement(etiquetaHtml);
    el.className = clase;
    el.textContent = texto;
    return el;
}

// Solo presentación: fecha y, debajo, quién lo hizo
function fechaConAutor(valor, autor) {
    const el = elementoVariable("div", "admin-doble", fecha(valor));
    if (autor) el.append(elementoVariable("small", "", "por " + autor));
    return el;
}

// Del nombre largo del proyecto ("02-N1-RESP-CL | Checklist ... | AUT") basta el código
function proyectoCorto(nombre) {
    return String(nombre || "").split("|")[0].trim();
}

// Las métricas se agrupan por nombre: una fila por métrica y, al lado, los proyectos que la usan
function listaUsoVariable(usadaPor) {
    const grupos = new Map();
    usadaPor.forEach(m => {
        const clave = m.nombre;
        if (!grupos.has(clave)) grupos.set(clave, []);
        if (m.proyecto) grupos.get(clave).push({ corto: proyectoCorto(m.proyecto), completo: m.proyecto });
    });
    const lista = document.createElement("ul");
    lista.className = "uso-lista";
    grupos.forEach((proyectosMetrica, nombre) => {
        const fila = document.createElement("li");
        const cabecera = elementoVariable("div", "uso-metrica", "");
        cabecera.append(elementoVariable("span", "uso-nombre", nombre),
            elementoVariable("span", "uso-cuenta", proyectosMetrica.length + (proyectosMetrica.length === 1 ? " proyecto" : " proyectos")));
        const chips = elementoVariable("div", "uso-proyectos", "");
        proyectosMetrica.forEach(pr => {
            const chip = elementoVariable("span", "uso-chip", pr.corto);
            chip.title = pr.completo;
            chips.append(chip);
        });
        fila.append(cabecera, chips);
        lista.append(fila);
    });
    return lista;
}

function abrirUsoVariable(v) {
    const usadaPor = Array.isArray(v.usada_por) ? v.usada_por : [];
    const modal = document.getElementById("modalUsoVariable");
    document.getElementById("usoVariableNombre").textContent = v.nombre;
    document.getElementById("usoVariableResumen").textContent = usadaPor.length +
        (usadaPor.length === 1 ? " métrica activa usa esta variable." : " métricas activas usan esta variable.");
    document.getElementById("usoVariableLista").replaceChildren(listaUsoVariable(usadaPor));
    bootstrap.Modal.getOrCreateInstance(modal).show();
}

function celdaUsadaPor(v) {
    const usadaPor = Array.isArray(v.usada_por) ? v.usada_por : [];
    if (!usadaPor.length) return elementoVariable("span", "text-body-secondary small", v.en_uso ? "Ninguna activa" : "Sin uso");
    const boton = document.createElement("button");
    boton.type = "button";
    boton.className = "uso-toggle";
    boton.setAttribute("aria-haspopup", "dialog");
    boton.innerHTML = '<i class="bi bi-diagram-3" aria-hidden="true"></i>';
    boton.append(elementoVariable("span", "", usadaPor.length + (usadaPor.length === 1 ? " métrica" : " métricas")));
    boton.addEventListener("click", () => abrirUsoVariable(v));
    return boton;
}

// Para desactivar una variable no puede haber métricas activas que la usen: se muestran las que faltan
async function desactivarVariable(v) {
    const usadaPor = Array.isArray(v.usada_por) ? v.usada_por : [];
    if (!usadaPor.length) return cambiarEstado("variables", v, false);
    const contenido = document.createElement("div");
    contenido.append(elementoVariable("p", "", "Para desactivar \"" + v.nombre + "\" primero desactiva " +
        (usadaPor.length === 1 ? "esta métrica activa que la usa:" : "estas " + usadaPor.length + " métricas activas que la usan:")));
    contenido.append(listaUsoVariable(usadaPor));
    const ir = await confirmar("Faltan métricas por desactivar", contenido, "Ver métricas activas");
    if (!ir) return;
    // Lleva a Métricas activas filtrando por el nombre de la variable (aparece en la ecuación)
    document.getElementById("buscarMetricaActiva").value = v.nombre;
    paginaMetricasActivas = 1;
    bootstrap.Tab.getOrCreateInstance(document.querySelector('[data-bs-target="#panel-metricas"]')).show();
}

function pintarVariables() {
    const datos = variablesDatos;
    const activas = datos.filter(v => v.habilitada).length;
    const cifras = {
        varTotalActivas: activas,
        varTotalInactivas: datos.length - activas,
        varTotalEnUso: datos.filter(v => (v.usada_por || []).length).length,
        cuentaVarActivas: activas,
        cuentaVarInactivas: datos.length - activas
    };
    Object.entries(cifras).forEach(([id, n]) => { document.getElementById(id).textContent = n.toLocaleString("es-CO"); });

    const columnas = [
        (v, i) => elementoVariable("span", "admin-numero", i + 1), // N° de fila (el id real queda en la base)
        v => elementoVariable("div", "admin-nombre", v.nombre),
        v => etiqueta(v.pais || v.pais_codigo || "Global", v.pais_codigo ? "info" : "secondary"),
        v => elementoVariable("span", "admin-valor", numeroFormateado(v.valor)),
        v => fechaConAutor(v.creado_en, v.creado_por),
        v => fechaConAutor(v.habilitada_en),
        v => celdaUsadaPor(v),
        v => v.modificado_por
    ];
    // Editar y eliminar solo si ninguna métrica enviada la usó; activar y desactivar siempre (cada uno con su permiso)
    const editar = v => v.en_uso || !puede("variables.editar") ? [] : [boton("Editar", "btn-outline-light", () => abrirVariable(v))];
    const hayAcciones = puede("variables.editar", "variables.estado", "variables.eliminar");

    pintarTabla("tablaVarActivas", datos.filter(v => v.habilitada), columnas, v => [
        ...editar(v),
        ...(puede("variables.estado") ? [boton("Desactivar", "btn-outline-danger", () => desactivarVariable(v))] : [])
    ], hayAcciones);

    pintarTabla("tablaVarInactivas", datos.filter(v => !v.habilitada), columnas, v => [
        ...editar(v),
        ...(puede("variables.estado") ? [boton("Reactivar", "btn-outline-success", () => cambiarEstado("variables", v, true))] : []),
        ...(v.en_uso || !puede("variables.eliminar") ? [] : [boton("Eliminar", "btn-danger", () => eliminar("variables", v))])
    ], hayAcciones);
}

const catalogosPrismaPorProyecto = new Map();

function numeroFormateado(valor) {
    return Number(valor).toLocaleString("es-CO", { maximumFractionDigits: 4 });
}

async function asegurarCatalogoPrisma(proyectoId) {
    const clave = String(proyectoId || "");
    if (!clave) return false;
    if (catalogosPrismaPorProyecto.has(clave)) return true;
    const respuesta = await llamar("/variables/prisma?proyecto_id=" + encodeURIComponent(clave));
    if (!respuesta) return false;
    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudieron cargar las fuentes de variables de PRISMA."), "error");
        return false;
    }
    catalogosPrismaPorProyecto.set(clave, await respuesta.json());
    return true;
}

// Todas las variables de PRISMA del proyecto: con dato y sin dato (con su motivo)
function variablesPrismaDelProyecto(proyectoId) {
    const catalogo = catalogosPrismaPorProyecto.get(String(proyectoId));
    if (!catalogo) return { conDato: [], sinDato: [], motivo: null };
    const variables = (catalogo.fuentes || []).flatMap(fuente => fuente.variables || []);
    const tieneDato = v => v.disponible && v.valor !== null && Number.isFinite(Number(v.valor));
    const fuenteCaida = (catalogo.fuentes || []).find(fuente => !fuente.disponible);
    return {
        conDato: variables.filter(tieneDato),
        sinDato: variables.filter(v => !tieneDato(v)),
        anexo: (catalogo.fuentes || []).flatMap(fuente => fuente.anexo || []),
        motivo: fuenteCaida ? fuenteCaida.motivo : null
    };
}

async function cargarVariables() {
    if (cargaVariablesEnCurso) return cargaVariablesEnCurso;

    cargaVariablesEnCurso = (async function () {
        const respuesta = await llamar("/variables");
        if (!respuesta || !respuesta.ok) return false;
        variablesDatos = await respuesta.json();
        variablesCargadas = true;
        pintarVariables();
        return true;
    })().finally(function () {
        cargaVariablesEnCurso = null;
    });

    return cargaVariablesEnCurso;
}

// Proyectos de PRISMA: llenan los filtros de métricas
let proyectos = [];

// Dice de dónde salen los proyectos. La copia local nunca se muestra como si fuera la API
async function mostrarOrigenProyectos() {
    const aviso = document.getElementById("avisoOrigenProyectos");
    const respuesta = await llamar("/prisma/estado");
    if (!aviso || !respuesta || !respuesta.ok) return;
    const { fuente, api, copia } = await respuesta.json();
    if (fuente === "api") {
        aviso.hidden = api.visibles > 0;
        aviso.textContent = api.visibles === null
            ? "La API de PRISMA (" + (api.ambiente || "sin URL") + ") todavía no se ha leído con éxito" + (api.ultimo_error ? ": " + api.ultimo_error : "") + "."
            : "La API de PRISMA (" + api.ambiente + ") devolvió 0 iniciativas visibles: no hay proyectos para mostrar.";
        return;
    }
    aviso.hidden = false;
    aviso.textContent = "Los proyectos de esta pantalla son de la copia local (" + (copia.implementadas ?? "sin dato") +
        " implementadas), no datos sincronizados: la lectura de la API de PRISMA está apagada.";
}

async function cargarProyectos() {
    mostrarOrigenProyectos();
    const respuesta = await llamar("/proyectos");
    if (!respuesta || !respuesta.ok) return;
    proyectos = await respuesta.json();

    const select = document.getElementById("selProyecto");
    while (select.options.length > 1) select.remove(1);
    proyectos.forEach(p => {
        const op = document.createElement("option");
        op.value = p.id;
        op.textContent = p.nombre;
        select.append(op);
    });

    if (!select.value && proyectos.length) {
        select.value = String(proyectos[0].id);
    }

}

function cerrarEditorVariable() {
    editandoVariableId = null;
    const editor = document.getElementById("editorVariable");
    if (editor) editor.hidden = true;
}

async function abrirVariable(v) {
    if (!(await cargarPaises())) return;
    editandoVariableId = v ? v.id : null;
    const titulo = document.getElementById("tituloEditorVariable");
    if (titulo) titulo.textContent = v ? "Editar variable personalizada" : "Agregar variable personalizada";
    document.getElementById("varNombre").value = v ? v.nombre : "";
    document.getElementById("varValor").value = v && v.valor !== null && v.valor !== undefined ? Number(v.valor) : "";
    document.getElementById("varPais").value = v && v.pais_codigo ? v.pais_codigo : "";

    const editor = document.getElementById("editorVariable");
    if (editor) {
        editor.hidden = false;
        editor.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    document.getElementById("varNombre").focus();
}

async function guardarVariable() {
    const editando = editandoVariableId !== null;

    const respuesta = await llamar(editando ? "/variables/" + editandoVariableId : "/variables", {
        method: editando ? "PUT" : "POST",
        body: JSON.stringify({
            nombre: document.getElementById("varNombre").value,
            proyecto_id: "",
            pais_codigo: document.getElementById("varPais").value,
            valor: document.getElementById("varValor").value
        })
    });
    if (!respuesta) return;

    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudo guardar la variable"), "error");
        return;
    }

    cerrarEditorVariable();
    mostrarToast(editando ? "Variable actualizada" : "Variable agregada", "exito");
    cargarVariables();
}

// 5. CÁLCULOS DE MÉTRICAS POR PROYECTO
let editandoMetricaId = null;
let nombreTablaMetrica = "";
let metricasDatos = [];
let gruposGlobales = [];
let gruposGlobalesCargados = false;
let editandoGrupoGlobalId = null;
// Cuántas métricas por página: se ajusta a las que caben en la pantalla (ver ajustarRecuadroAdmin)
let METRICAS_ACTIVAS_POR_PAGINA = 6;
let paginaMetricasActivas = 1;
let totalPaginasMetricasActivas = 1;
const OPERADORES = ["+", "-", "*", "/", "%", "^", "(", ")"];

const proyectoElegido = () => document.getElementById("selProyecto").value;
const numeroEs = n => Number(n).toLocaleString("es-CO", { maximumFractionDigits: 6 });

function nombreTablaDesdeMetrica(nombre) {
    let tabla = nombre.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 63);
    if (tabla.length < 3 && tabla) tabla = ("met_" + tabla).slice(0, 63);
    return tabla;
}

function variablesPersonalizadasUtilizables(proyId) {
    const { conDato, sinDato } = variablesPrismaDelProyecto(proyId);
    const reservadas = new Set([...conDato, ...sinDato].map(variable => variable.nombre.toLowerCase()));
    return variablesDatos.filter(v =>
        v.habilitada &&
        (v.proyecto_id === null || String(v.proyecto_id) === String(proyId)) &&
        !reservadas.has(v.nombre.toLowerCase()));
}

// Variables que se pueden usar: pestañas en bloque (métricas del proyecto, personalizadas y PRISMA)
// y cada elemento en un recuadro. Los que no tienen valor van al final.
// Las de PRISMA se muestran con un nombre corto; en la ecuación se inserta su nombre técnico (api_...).
let pestanaElementos = "metricas";
let elementosPorTipo = { metricas: [], personalizadas: [], ejecuciones: [] };
// Pestaña «Ejecuciones»: tres secciones separadas por una línea, solo con lo que entrega PRISMA.
// 1) Ejecuciones: los totales por estatus (endpoint /ejecuciones).
//    Es la lista de la planilla del usuario, en su orden: siempre se muestra completa, tenga o no dato.
const EJECUCIONES_TOTALES = [
    ["api_ejecuciones_exitosas", "Total de Exitosas"],
    ["api_ejecuciones_fallidas", "Total de Fallidas"],
    ["api_ejecuciones_parciales", "Total de parcial"],
    ["api_ejecuciones_canceladas", "Total de canceladas"],
    ["api_ejecuciones_timeout", "Total de timeout"],
    ["api_ejecuciones_total", "Total de ejecuciones"]
];
// 2) Variables: los campos de cada ejecución de PRISMA. Los numéricos (suma del período) se pueden usar en una
//    ecuación; fecha, recepción y status son datos de cada ejecución y no tienen un valor numérico.
const EJECUCIONES_CAMPOS = [
    { titulo: "Fecha de ejecución" },
    { titulo: "Fecha de recepción" },
    { titulo: "Tiempo de ejecución", nombre: "api_ejecuciones_duracion_total_seg" },
    { titulo: "Status de ejecución" },
    { titulo: "Cantidad", nombre: "api_ejecuciones_cantidad" }
];
// 3) Anexo de detalle: lo que entrega /iniciativas/<código> y no es parte de la métrica (cobertura, multa y metas de KPI).
//    Se omiten los valores que calcula MIDAS y que PRISMA no entrega.
const ANEXO_OMITIDAS = new Set(["api_minutos_caso_manual", "api_meses_operacion", "api_cobertura_elementos_total",
    "api_cobertura_elementos_automatizados", "api_cobertura_elementos_no_cubiertos"]);
// Pestaña «Métricas»: lo que es parte de la métrica del proyecto (horas estimadas y parámetros de evaluación de PRISMA:
// volumen, tiempo manual mín./prom./máx., % automatizado, % por nivel y versión)
const PARAMETROS_METRICA = new Set(["api_hh_estimadas_mes", "api_volumen_mensual", "api_tiempo_manual_min",
    "api_tiempo_manual_promedio", "api_tiempo_manual_max", "api_porcentaje_automatizacion", "api_pct_n1", "api_pct_n2",
    "api_pct_n3", "api_parametros_version"]);
const SECCIONES_PESTANA = {
    metricas: ["Métricas del proyecto", "Parámetros de la métrica"],
    ejecuciones: ["Ejecuciones", "Variables", "Anexo de detalle"]
};

function recuadroElemento(elemento) {
    const recuadro = document.createElement("button");
    recuadro.type = "button";
    recuadro.className = "elemento-recuadro" + (elemento.sinValor ? " sin-dato" : "");
    recuadro.title = (elemento.descripcion ? elemento.descripcion + "\n" : "") + "Pulsa para insertar «" + elemento.nombre + "»";
    if (elemento.titulo) {
        // Variable de PRISMA: nombre corto y su valor (el nombre técnico queda en el texto de ayuda)
        recuadro.classList.add("elemento-prisma");
        recuadro.append(elementoVariable("span", "elemento-nombre", elemento.titulo),
            elementoVariable("span", "elemento-detalle", elemento.detalle));
    } else {
        recuadro.append(elementoVariable("span", "elemento-nombre", elemento.nombre));
        if (elemento.detalle) recuadro.append(elementoVariable("span", "elemento-detalle", elemento.detalle));
    }
    // Todos se pueden insertar. Los informativos (fecha, status, datos descriptivos) no tienen valor numérico:
    // en la ecuación avisan de que no tienen dato en vez de calcular algo inventado.
    if (elemento.informativo) recuadro.title = elemento.descripcion + "\nPulsa para insertar «" + elemento.nombre + "»";
    recuadro.addEventListener("click", () => insertarEnEcuacion(elemento.nombre));
    return recuadro;
}

// Recuadro de prisma: variable con su nombre simple, valor y motivo cuando no tiene dato
function elementoPrisma(v, conDato) {
    return conDato
        ? { nombre: v.nombre, titulo: v.etiqueta || v.nombre, detalle: numeroFormateado(v.valor), descripcion: v.etiqueta, grupo: v.grupo }
        : { nombre: v.nombre, titulo: v.etiqueta || v.nombre, detalle: v.no_aplica ? "No aplica" : "Sin dato", sinValor: true, noAplica: Boolean(v.no_aplica), grupo: v.grupo,
            descripcion: (v.etiqueta ? v.etiqueta + ". " : "") + (v.motivo || "Sin datos leídos de PRISMA") };
}

// Solo se ofrecen las variables que tienen dato para ESTE proyecto (un 0 real es un dato). Las que salen "Sin dato" o
// "No aplica" no se muestran: se cuentan aparte ({ titulo, motivo, noAplica }) para avisarlo bajo la lista.
const ocultaDe = (v, titulo) => ({ titulo: titulo || v.etiqueta || v.nombre, motivo: v.motivo || "Sin dato en PRISMA", noAplica: Boolean(v.no_aplica) });

// Arma la pestaña «Ejecuciones» en sus tres secciones (cada elemento lleva su `seccion`)
function elementosEjecuciones(conDato, sinDato, anexoPrisma = []) {
    const titulos = new Map([...EJECUCIONES_TOTALES, ...EJECUCIONES_CAMPOS.filter(c => c.nombre).map(c => [c.nombre, c.titulo])]);
    // Las secciones «Ejecuciones» y «Variables» (planilla) se muestran siempre; el resto solo si tiene dato
    const porNombre = new Map([...conDato.map(v => [v.nombre, elementoPrisma(v, true)]),
        ...sinDato.filter(v => titulos.has(v.nombre)).map(v => [v.nombre, elementoPrisma(v, false)])]);
    const con = (nombre, titulo, seccion) => {
        const elemento = porNombre.get(nombre);
        return elemento ? { ...elemento, titulo, seccion } : null;
    };
    const ejecuciones = EJECUCIONES_TOTALES.map(([nombre, titulo]) => con(nombre, titulo, 0));
    const campos = EJECUCIONES_CAMPOS.map(c => c.nombre
        ? con(c.nombre, c.titulo, 1)
        : { nombre: "api_ejecucion_" + c.titulo.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_"), titulo: c.titulo, detalle: "Dato de cada ejecución", informativo: true, seccion: 1,
            descripcion: c.titulo + ": dato de cada ejecución en PRISMA, sin valor numérico para una ecuación." });
    const esAnexo = v => (v.grupo === "proyecto" || v.grupo === "kpi") && !ANEXO_OMITIDAS.has(v.nombre) && !PARAMETROS_METRICA.has(v.nombre);
    // Anexo de detalle: lo más importante del endpoint de detalle: datos descriptivos (texto, no van en una ecuación)
    // y, con dato, cobertura, multa y metas de KPI (los parámetros de la métrica están en la pestaña Métricas)
    const descriptivos = anexoPrisma.map(a => ({
        nombre: "api_detalle_" + a.etiqueta.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_"), titulo: a.etiqueta, detalle: a.valor, informativo: true, seccion: 2,
        descripcion: a.etiqueta + ": " + a.valor + ". Dato del detalle de la iniciativa en PRISMA; no se usa en una ecuación."
    }));
    const anexo = descriptivos.concat(conDato.filter(esAnexo).map(v => ({ ...elementoPrisma(v, true), seccion: 2 })));
    return {
        elementos: [...ejecuciones, ...campos].filter(Boolean).concat(anexo),
        ocultas: sinDato.filter(esAnexo).map(v => ocultaDe(v))
    };
}

// Parámetros de PRISMA que son parte de la métrica del proyecto (van en la pestaña Métricas)
function parametrosMetrica(conDato, sinDato) {
    return {
        elementos: conDato.filter(v => PARAMETROS_METRICA.has(v.nombre)).map(v => ({ ...elementoPrisma(v, true), seccion: 1 })),
        ocultas: sinDato.filter(v => PARAMETROS_METRICA.has(v.nombre)).map(v => ocultaDe(v))
    };
}

// Línea bajo la lista: cuántas variables de esta pestaña se ocultaron por no tener dato, con la opción de ver cuáles
function pintarOcultas() {
    const caja = document.getElementById("elementosOcultas");
    if (!caja) return;
    const lista = (elementosPorTipo.ocultas && elementosPorTipo.ocultas[pestanaElementos]) || [];
    caja.hidden = !lista.length;
    if (!lista.length) return;
    caja.querySelector("summary").textContent = lista.length + (lista.length === 1 ? " variable oculta" : " variables ocultas") +
        " porque este proyecto no tiene el dato · ver cuáles";
    caja.querySelector("ul").replaceChildren(...lista.map(o => {
        const item = document.createElement("li");
        item.textContent = o.titulo + " — " + (o.noAplica ? "No aplica" : "Sin dato") + " (" + o.motivo + ")";
        return item;
    }));
}

// Variables de PRISMA (api_...) que una métrica usa y que ESTE proyecto no tiene con dato (o no tiene del todo).
// Devuelve null si todavía no se cargó el catálogo del proyecto. No cambia nada de la métrica: solo avisa.
function datosFaltantesDeMetrica(m) {
    if (!m || !catalogosPrismaPorProyecto.has(String(m.proyecto_id))) return null;
    const { conDato, sinDato } = variablesPrismaDelProyecto(m.proyecto_id);
    const conNombre = new Set(conDato.map(v => v.nombre.toLowerCase()));
    const sinNombre = new Map(sinDato.map(v => [v.nombre.toLowerCase(), v]));
    const usadas = new Set([...(m.variables_usadas || []), ...(String(m.ecuacion || "").match(/\bapi_[a-z0-9_]+\b/gi) || [])]
        .map(n => String(n).toLowerCase()).filter(n => n.startsWith("api_")));
    return [...usadas].filter(n => !conNombre.has(n)).map(n => {
        const v = sinNombre.get(n);
        return v ? (v.etiqueta || v.nombre) + " (" + (v.no_aplica ? "No aplica" : "Sin dato") + ")" : n + " (este proyecto no la tiene en PRISMA)";
    });
}

function textoDatosFaltantes(faltantes) {
    return "A esta métrica le falta el dato de: " + faltantes.join("; ") + ". La métrica no se modificó, pero no podrá calcularse hasta que PRISMA tenga ese dato.";
}

function pintarAvisoFaltantes(id, faltantes) {
    const aviso = document.getElementById(id);
    if (!aviso) return;
    aviso.hidden = !(faltantes && faltantes.length);
    aviso.textContent = aviso.hidden ? "" : textoDatosFaltantes(faltantes);
}

function actualizarChipsEcuacion() {
    if (!Number.isInteger(proyectoModal)) return;
    const proyecto = proyectos.find(p => p.id === proyectoModal);
    document.getElementById("elementosProyecto").textContent = proyecto ? proyecto.nombre : "el proyecto";

    const { conDato, sinDato, anexo, motivo } = variablesPrismaDelProyecto(proyectoModal);
    const parametros = parametrosMetrica(conDato, sinDato);
    const ejecuciones = elementosEjecuciones(conDato, sinDato, anexo);
    elementosPorTipo = {
        metricas: metricasDatos
            .filter(x => x.estado === "activa" && x.proyecto_id === proyectoModal && x.id !== editandoMetricaId)
            .map(x => ({ nombre: x.nombre, detalle: "", descripcion: x.descripcion, seccion: 0 }))
            .concat(parametros.elementos),
        personalizadas: variablesPersonalizadasUtilizables(proyectoModal)
            .map(v => ({ nombre: v.nombre, detalle: numeroFormateado(v.valor) + (v.pais_codigo ? " · " + v.pais_codigo : ""), descripcion: v.pais || "" })),
        ejecuciones: ejecuciones.elementos
    };
    elementosPorTipo.ocultas = { metricas: parametros.ocultas, personalizadas: [], ejecuciones: ejecuciones.ocultas };
    elementosPorTipo.vacio = {
        metricas: "Aún no hay métricas activas en este proyecto.",
        personalizadas: "No hay variables personalizadas activas. Créalas en la sección Variables.",
        ejecuciones: motivo || "PRISMA todavía no trae datos para este proyecto."
    };
    document.querySelectorAll("[data-cuenta]").forEach(cuenta => {
        const lista = elementosPorTipo[cuenta.dataset.cuenta];
        cuenta.textContent = lista.filter(e => !e.sinValor && !e.informativo).length;
    });
    pintarElementos();
    reajustarEditorMetrica();
}

// Con otro contenido en la lista cambia el alto de sus recuadros: se recalcula lo que cabe
function reajustarEditorMetrica() {
    const editor = document.getElementById("editorMetrica");
    if (editor && !editor.hidden) ajustarAltoEditorMetrica();
    actualizarAvisoMas();
}

function pintarElementos() {
    pintarOcultas();
    document.querySelectorAll(".elementos-pestana").forEach(pestana => {
        const activa = pestana.dataset.tipo === pestanaElementos;
        pestana.classList.toggle("active", activa);
        pestana.setAttribute("aria-selected", String(activa));
    });
    const texto = document.getElementById("buscarElemento").value.trim().toLowerCase();
    const todos = elementosPorTipo[pestanaElementos] || [];
    const visibles = todos.filter(e => !texto || (e.nombre + " " + (e.titulo || "") + " " + (e.descripcion || "")).toLowerCase().includes(texto));
    const conValor = visibles.filter(e => !e.sinValor);
    const sinValor = visibles.filter(e => e.sinValor);
    const lista = document.getElementById("elementosLista");
    if (!visibles.length) {
        lista.replaceChildren(elementoVariable("p", "elementos-vacio",
            texto && todos.length ? "Nada coincide con la búsqueda." : elementosPorTipo.vacio[pestanaElementos]));
        return;
    }
    const contenido = [];
    if (SECCIONES_PESTANA[pestanaElementos]) {
        // Secciones, cada una con su título y una línea que las separa (con y sin dato, juntas)
        SECCIONES_PESTANA[pestanaElementos].forEach((titulo, i) => {
            const deSeccion = visibles.filter(e => e.seccion === i);
            if (!deSeccion.length) return;
            contenido.push(elementoVariable("h4", "elementos-separador", titulo));
            const rejilla = elementoVariable("div", "elementos-rejilla", "");
            rejilla.append(...deSeccion.map(recuadroElemento));
            contenido.push(rejilla);
        });
        lista.replaceChildren(...contenido);
        return;
    }
    if (conValor.length) {
        const rejilla = elementoVariable("div", "elementos-rejilla", "");
        rejilla.append(...conValor.map(recuadroElemento));
        contenido.push(rejilla);
    }
    if (sinValor.length) {
        contenido.push(elementoVariable("h4", "elementos-separador", "Sin dato todavía (" + sinValor.length + ")"));
        const rejilla = elementoVariable("div", "elementos-rejilla", "");
        rejilla.append(...sinValor.map(recuadroElemento));
        contenido.push(rejilla);
    }
    lista.replaceChildren(...contenido);
}

document.querySelectorAll(".elementos-pestana").forEach(pestana => pestana.addEventListener("click", () => {
    pestanaElementos = pestana.dataset.tipo;
    document.getElementById("buscarElemento").value = "";
    pintarElementos();
    reajustarEditorMetrica();
}));

// Celdas compartidas por borradores, métricas activas e historial
function celdaMetrica(m) {
    const el = document.createElement("div");
    el.append(elementoVariable("div", "admin-nombre", m.nombre));
    if (m.descripcion) el.append(elementoVariable("div", "metrica-detalle", m.descripcion));
    // Si usa una variable de PRISMA que su proyecto no tiene con dato: se avisa, la métrica no se toca
    const faltantes = datosFaltantesDeMetrica(m);
    if (faltantes && faltantes.length) {
        const aviso = elementoVariable("div", "metrica-falta-dato", "Falta el dato de: " + faltantes.join("; "));
        aviso.title = textoDatosFaltantes(faltantes);
        el.append(aviso);
    }
    return el;
}

// Trae las variables de PRISMA de los proyectos de las métricas para avisar cuáles les faltan; si llegó alguno nuevo, repinta
async function precargarCatalogosDeMetricas() {
    const ids = [...new Set(metricasDatos.map(m => m.proyecto_id).filter(Number.isInteger))]
        .filter(id => !catalogosPrismaPorProyecto.has(String(id)));
    if (!ids.length) return;
    const antes = catalogosPrismaPorProyecto.size;
    await Promise.all(ids.map(id => asegurarCatalogoPrisma(id)));
    if (catalogosPrismaPorProyecto.size > antes) pintarCalculos();
}

const nivelesDetalle = { 2: "Detalle por iniciativa", 3: "Detalle global", 4: "Detalle anual" };

function celdaDestino(m, conNivel = true) {
    const el = elementoVariable("div", "metrica-destino", "");
    if (conNivel) el.append(etiqueta(nivelesDetalle[m.capa] || nivelesDetalle[2], "info"));
    // Las métricas nuevas siempre son Globales; solo se marca la Única que venga de antes
    if (m.tipo_resultado === "unica") el.append(etiquetaTipoResultado(m.tipo_resultado));
    if (m.grupo_global_nombre) el.append(elementoVariable("small", "", "Grupo: " + m.grupo_global_nombre));
    return el;
}

function pintarCalculos() {
    const proy = proyectoElegido();
    const texto = document.getElementById("buscarMetrica").value.trim().toLowerCase();

    const nueva = document.getElementById("btnNuevaMetrica");
    if (nueva) {
        nueva.disabled = !proy;
        nueva.title = proy ? "" : "Elige un proyecto primero";
    }

    const filas = metricasDatos.filter(m =>
        (!proy || String(m.proyecto_id) === proy) &&
        (!texto || [m.nombre, m.grupo_global_nombre].filter(Boolean).join(" ").toLowerCase().includes(texto)));

    const borradores = filas.filter(m => m.estado === "borrador");
    const cuentaBorradores = document.getElementById("cuentaBorradores");
    if (cuentaBorradores) cuentaBorradores.textContent = borradores.length.toLocaleString("es-CO");

    pintarTabla("tablaMetBorradores", borradores, [
        (m, i) => elementoVariable("span", "admin-numero", i + 1),
        m => celdaMetrica(m),
        m => m.proyecto_nombre,
        m => codigo(m.ecuacion),
        m => celdaDestino(m),
        m => m.creado_por
    ], m => [
        boton("Editar", "btn-outline-light", () => abrirMetrica(m)),
        ...(puede("metricas.enviar") ? [boton("Rectificar y enviar", "btn-success", () => abrirRectificar(m))] : []),
        boton("Eliminar", "btn-danger", () => eliminarBorrador(m))
    ], puede("metricas.borradores"));

    pintarMetricasActivas();
}

function pintarMetricasActivas() {
    const texto = document.getElementById("buscarMetricaActiva").value.trim().toLowerCase();
    const filasFiltradas = metricasDatos.filter(m =>
        m.estado === "activa" &&
        (!texto || [m.nombre, m.grupo_global_nombre, m.proyecto_nombre, m.descripcion, m.ecuacion, m.creado_por, m.tipo_resultado]
            .filter(Boolean).join(" ").toLowerCase().includes(texto)))
        .sort((a, b) => {
            const fechaA = Date.parse(a.creado_en || a.enviada_en) || 0;
            const fechaB = Date.parse(b.creado_en || b.enviada_en) || 0;
            return fechaB - fechaA || Number(b.id) - Number(a.id);
        });

    totalPaginasMetricasActivas = Math.max(1, Math.ceil(filasFiltradas.length / METRICAS_ACTIVAS_POR_PAGINA));
    paginaMetricasActivas = Math.min(Math.max(paginaMetricasActivas, 1), totalPaginasMetricasActivas);
    const inicio = (paginaMetricasActivas - 1) * METRICAS_ACTIVAS_POR_PAGINA;
    document.getElementById("estadoPaginaMetricas").textContent =
        "Mostrando " + (filasFiltradas.length ? inicio + 1 : 0) +
        "–" + Math.min(inicio + METRICAS_ACTIVAS_POR_PAGINA, filasFiltradas.length) +
        " de " + filasFiltradas.length + " métricas";
    document.getElementById("numeroPaginaMetricas").value = paginaMetricasActivas;
    document.getElementById("numeroPaginaMetricas").max = totalPaginasMetricasActivas;
    document.getElementById("totalPaginasMetricas").textContent = totalPaginasMetricasActivas;
    document.getElementById("primeraPaginaMetricas").disabled = paginaMetricasActivas <= 1;
    document.getElementById("paginaAnteriorMetricas").disabled = paginaMetricasActivas <= 1;
    document.getElementById("paginaSiguienteMetricas").disabled = paginaMetricasActivas >= totalPaginasMetricasActivas;
    document.getElementById("ultimaPaginaMetricas").disabled = paginaMetricasActivas >= totalPaginasMetricasActivas;

    pintarTabla("tablaMetActivas", filasFiltradas.slice(inicio, inicio + METRICAS_ACTIVAS_POR_PAGINA), [
        (m, i) => elementoVariable("span", "admin-numero", inicio + i + 1),
        m => celdaMetrica(m),
        m => m.proyecto_nombre,
        m => celdaDestino(m),
        m => {
            const el = document.createElement("div");
            el.append(codigo(m.ecuacion), elementoVariable("small", "metrica-formato", "Formato: " + (m.formato === "tabla" ? "Tabla" : "Texto plano")));
            return el;
        },
        m => elementoVariable("span", "text-nowrap", fecha(m.enviada_en)),
        m => m.creado_por
    ], m => [
        boton("Desactivar", "btn-outline-danger", () => desactivarMetrica(m))
    ], puede("metricas.estado"));
}

async function cargarCalculos() {
    const [rm, gruposCargados] = await Promise.all([
        llamar("/calculos"),
        gruposGlobalesCargados ? Promise.resolve(true) : cargarGruposGlobales(),
        variablesCargadas ? Promise.resolve(true) : cargarVariables()
    ]);
    if (!rm || !rm.ok || !gruposCargados) return;
    metricasDatos = await rm.json();
    pintarCalculos();
    precargarCatalogosDeMetricas();
}

async function cargarGruposGlobales() {
    const respuesta = await llamar("/grupos-globales");
    if (!respuesta || !respuesta.ok) {
        gruposGlobalesCargados = false;
        if (respuesta && !respuesta.ok) {
            mostrarToast(await mensajeError(respuesta, "No se pudieron cargar los grupos Globales"), "error");
        }
        return false;
    }

    gruposGlobales = await respuesta.json();
    gruposGlobalesCargados = true;
    pintarGruposGlobales();
    actualizarOpcionesGrupoGlobal();
    return true;
}

function pintarGruposGlobales() {
    const cuerpo = document.getElementById("tablaGruposGlobales");
    if (!cuerpo) return;
    const encabezadoAcciones = cuerpo.closest("table").querySelector("thead th:last-child");
    const hayAcciones = puede("grupos.editar", "grupos.eliminar");
    if (encabezadoAcciones) encabezadoAcciones.hidden = !hayAcciones;
    document.getElementById("cuentaGrupos").textContent = gruposGlobales.length.toLocaleString("es-CO");
    pintarTabla("tablaGruposGlobales", gruposGlobales, [
        grupo => elementoVariable("div", "admin-nombre", grupo.nombre),
        grupo => grupo.descripcion,
        grupo => elementoVariable("span", "metrica-conteo", numeroEs(grupo.metricas_asignadas))
    ], grupo => [
        ...(puede("grupos.editar") ? [boton("Editar", "btn-outline-light", () => abrirGrupoGlobal(grupo))] : []),
        ...(puede("grupos.eliminar") ? [boton("Eliminar", "btn-outline-danger", () => eliminarGrupoGlobal(grupo))] : [])
    ], hayAcciones);
}

function actualizarOpcionesGrupoGlobal() {
    const selector = document.getElementById("metGrupoGlobal");
    if (!selector) return;
    const valorAnterior = selector.value;
    selector.replaceChildren(new Option("Selecciona un grupo", ""));
    gruposGlobales.forEach(grupo => {
        const descripcion = String(grupo.descripcion || "").trim();
        const detalle = descripcion.length > 60 ? descripcion.slice(0, 57) + "…" : descripcion;
        const opcion = new Option(grupo.nombre + (detalle ? " — " + detalle : ""), String(grupo.id));
        selector.append(opcion);
    });
    if (gruposGlobales.some(grupo => String(grupo.id) === valorAnterior)) {
        selector.value = valorAnterior;
    }
}

function actualizarCampoGrupoGlobal() {
    document.getElementById("ayudaGrupoGlobal").textContent = gruposGlobales.length
        ? "Los resultados de un mismo grupo se suman en el Resumen."
        : "No hay grupos disponibles. Crea uno en Grupos Globales antes de guardar la métrica.";
}

function abrirGrupoGlobal(grupo) {
    editandoGrupoGlobalId = grupo ? grupo.id : null;
    document.getElementById("grupoGlobalId").value = grupo ? grupo.id : "";
    document.getElementById("grupoGlobalNombre").value = grupo ? grupo.nombre : "";
    document.getElementById("grupoGlobalDescripcion").value = grupo ? (grupo.descripcion || "") : "";
    document.getElementById("formGrupoGlobal").hidden = false;
    document.getElementById("grupoGlobalNombre").focus();
}

function cerrarEditorGrupoGlobal() {
    editandoGrupoGlobalId = null;
    document.getElementById("formGrupoGlobal").reset();
    document.getElementById("formGrupoGlobal").hidden = true;
}

async function guardarGrupoGlobal(evento) {
    evento.preventDefault();
    const editando = editandoGrupoGlobalId !== null;
    const respuesta = await llamar(
        editando ? "/grupos-globales/" + editandoGrupoGlobalId : "/grupos-globales",
        {
            method: editando ? "PUT" : "POST",
            body: JSON.stringify({
                nombre: document.getElementById("grupoGlobalNombre").value,
                descripcion: document.getElementById("grupoGlobalDescripcion").value
            })
        }
    );
    if (!respuesta) return;
    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudo guardar el grupo Global"), "error");
        return;
    }

    cerrarEditorGrupoGlobal();
    mostrarToast(editando ? "Grupo Global actualizado" : "Grupo Global creado", "exito");
    gruposGlobalesCargados = false;
    await cargarGruposGlobales();
    await cargarCalculos();
}

async function eliminarGrupoGlobal(grupo) {
    const ok = await confirmar(
        "Eliminar grupo Global",
        '¿Eliminar "' + grupo.nombre + '"? Solo se pueden eliminar grupos sin métricas asignadas.',
        "Eliminar"
    );
    if (!ok) return;

    const respuesta = await llamar("/grupos-globales/" + grupo.id, { method: "DELETE" });
    if (!respuesta) return;
    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudo eliminar el grupo Global"), "error");
        return;
    }

    mostrarToast("Grupo Global eliminado", "exito");
    gruposGlobalesCargados = false;
    await cargarGruposGlobales();
    await cargarCalculos();
}

document.getElementById("selProyecto").addEventListener("change", async function () {
    pintarCalculos();
    const editorAbierto = !document.getElementById("editorMetrica").hidden;
    const nuevo = Number(this.value);
    if (!editorAbierto || editandoMetricaId !== null || !Number.isInteger(nuevo) || nuevo === proyectoModal) return;
    proyectoModal = nuevo;
    document.getElementById("metProyectoTexto").textContent = (proyectos.find(p => p.id === nuevo) || {}).nombre || "";
    document.getElementById("resultadoPrevia").hidden = true;
    actualizarChipsEcuacion(); // muestra lo que ya hay mientras llega el catálogo de PRISMA
    if (await asegurarCatalogoPrisma(nuevo) && proyectoModal === nuevo) actualizarChipsEcuacion();
});
document.getElementById("buscarElemento").addEventListener("input", () => { pintarElementos(); actualizarAvisoMas(); });
document.getElementById("buscarMetrica").addEventListener("input", pintarCalculos);
document.getElementById("buscarMetricaActiva").addEventListener("input", function () {
    paginaMetricasActivas = 1;
    pintarMetricasActivas();
});

document.getElementById("primeraPaginaMetricas").addEventListener("click", function () {
    if (paginaMetricasActivas > 1) { paginaMetricasActivas = 1; pintarMetricasActivas(); }
});
document.getElementById("paginaAnteriorMetricas").addEventListener("click", function () {
    if (paginaMetricasActivas > 1) { paginaMetricasActivas--; pintarMetricasActivas(); }
});
document.getElementById("paginaSiguienteMetricas").addEventListener("click", function () {
    if (paginaMetricasActivas < totalPaginasMetricasActivas) { paginaMetricasActivas++; pintarMetricasActivas(); }
});
document.getElementById("ultimaPaginaMetricas").addEventListener("click", function () {
    if (paginaMetricasActivas < totalPaginasMetricasActivas) {
        paginaMetricasActivas = totalPaginasMetricasActivas;
        pintarMetricasActivas();
    }
});
document.getElementById("numeroPaginaMetricas").addEventListener("change", function () {
    const solicitada = Number.parseInt(this.value, 10);
    if (!Number.isInteger(solicitada)) {
        this.value = paginaMetricasActivas;
        return;
    }
    paginaMetricasActivas = Math.min(Math.max(solicitada, 1), totalPaginasMetricasActivas);
    pintarMetricasActivas();
});
document.getElementById("numeroPaginaMetricas").addEventListener("keydown", function (evento) {
    if (evento.key === "Enter") {
        evento.preventDefault();
        this.dispatchEvent(new Event("change"));
    }
});

async function desactivarMetrica(m) {
    const ok = await confirmar("Desactivar métrica", "¿Desactivar \"" + m.nombre + "\"? Pasará al historial de métricas.", "Desactivar");
    if (!ok) return;
    const r = await llamar("/calculos/" + m.id + "/desactivar", { method: "PATCH" });
    if (!r) return;
    if (!r.ok) { mostrarToast(await mensajeError(r, "No se pudo desactivar"), "error"); return; }
    mostrarToast("Métrica desactivada: ahora está en el historial", "aviso");
    cargarCalculos();
}

async function eliminarBorrador(m) {
    const ok = await confirmar("Eliminar borrador", "¿Eliminar el borrador \"" + m.nombre + "\"?", "Eliminar");
    if (!ok) return;
    const r = await llamar("/calculos/" + m.id, { method: "DELETE" });
    if (!r) return;
    if (!r.ok) { mostrarToast(await mensajeError(r, "No se pudo eliminar"), "error"); return; }
    mostrarToast("Borrador eliminado", "exito");
    cargarCalculos();
}

// ----- Editor de métrica (borrador) -----
let proyectoModal = null;

function insertarEnEcuacion(texto) {
    const t = document.getElementById("metEcuacion");
    const ini = t.selectionStart ?? t.value.length, fin = t.selectionEnd ?? t.value.length;
    const antes = t.value.slice(0, ini), despues = t.value.slice(fin);
    const sep = (/\s$/.test(antes) || antes === "") ? "" : " ";
    t.value = antes + sep + texto + " " + despues;
    t.focus();
    const pos = (antes + sep + texto + " ").length;
    t.setSelectionRange(pos, pos);
}

function chip(texto, clase, accion) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-sm " + clase + " me-1 mb-1";
    b.textContent = texto;
    b.addEventListener("click", accion);
    return b;
}

async function abrirMetrica(m) {
    editandoMetricaId = m ? m.id : null;
    nombreTablaMetrica = m ? m.nombre_tabla : "";
    document.getElementById("panelRectificar").hidden = true;
    proyectoModal = m ? m.proyecto_id : Number(proyectoElegido());
    if (!Number.isInteger(proyectoModal)) return;
    // Siempre se vuelven a pedir las variables del proyecto, para no mostrar datos viejos (PRISMA se lee cada 24 h)
    catalogosPrismaPorProyecto.delete(String(proyectoModal));
    await Promise.all([
        variablesCargadas ? Promise.resolve(true) : cargarVariables(),
        asegurarCatalogoPrisma(proyectoModal)
    ]);

    const nombreProy = m ? m.proyecto_nombre : (proyectos.find(p => p.id === proyectoModal) || {}).nombre;

    document.getElementById("tituloEditorMetrica").textContent = m ? "Editar borrador" : "Nueva métrica";
    document.getElementById("metProyectoTexto").textContent = nombreProy || "";
    document.getElementById("metNombre").value = m ? m.nombre : "";
    document.getElementById("metEcuacion").value = m ? m.ecuacion : "";
    document.getElementById("metDescripcion").value = (m && m.descripcion) ? m.descripcion : "";
    document.getElementById("metCapa").value = m && nivelesDetalle[m.capa] ? String(m.capa) : "3";
    actualizarOpcionesGrupoGlobal();
    document.getElementById("metGrupoGlobal").value = m && m.grupo_global_id
        ? String(m.grupo_global_id)
        : "";
    actualizarCampoGrupoGlobal();
    const previa = document.getElementById("resultadoPrevia");
    previa.replaceChildren();
    previa.hidden = true;

    const ops = document.getElementById("chipsOperadores");
    ops.replaceChildren(...OPERADORES.map(o => chip(o, "btn-outline-secondary", () => insertarEnEcuacion(o))));

    document.getElementById("buscarElemento").value = "";
    pestanaElementos = "metricas";
    actualizarChipsEcuacion();
    avisarDatosFaltantesEnEditor();

    const editor = document.getElementById("editorMetrica");
    editor.hidden = false;
    document.getElementById("metNombre").focus({ preventScroll: true });
    mostrarSeccionCompleta(editor);
}

// Aviso en el editor si la ecuación (guardada o recién escrita) usa una variable que este proyecto no tiene con dato
function avisarDatosFaltantesEnEditor() {
    if (!Number.isInteger(proyectoModal)) return;
    pintarAvisoFaltantes("avisoFaltantesEditor", datosFaltantesDeMetrica({
        proyecto_id: proyectoModal, ecuacion: document.getElementById("metEcuacion").value
    }));
}
document.getElementById("metEcuacion").addEventListener("input", avisarDatosFaltantesEnEditor);

// Baja hasta una sección (el editor de métricas o la revisión antes de enviar) y la deja completa en la pantalla.
// Se espera a que la página termine de acomodarse; si el editor es más alto que la pantalla, la lista de
// "Disponibles" se acorta (con su propio desplazamiento, como siempre) hasta que todo quepa.
function mostrarSeccionCompleta(seccion) {
    requestAnimationFrame(() => requestAnimationFrame(() => {
        ajustarAltoEditorMetrica();
        const arriba = seccion.getBoundingClientRect().top + window.scrollY - 12;
        window.scrollTo({ top: Math.max(0, arriba), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }));
}

// Aviso bajo la lista: qué secciones (o cuántas variables) hay más abajo, para que se sepa que hay más. Al pulsarlo baja.
function actualizarAvisoMas() {
    const lista = document.getElementById("elementosLista");
    const aviso = document.getElementById("elementosMas");
    if (!lista || !aviso) return;
    const fondo = lista.getBoundingClientRect().bottom - 4;
    const ocultas = [...lista.querySelectorAll(".elementos-separador")].filter(s => s.getBoundingClientRect().top >= fondo);
    const hayMas = lista.scrollHeight - lista.scrollTop - lista.clientHeight > 4;
    aviso.hidden = !hayMas;
    if (!hayMas) return;
    aviso.querySelector("span").textContent = ocultas.length
        ? "Más abajo: " + ocultas.map(s => s.textContent).join(" · ")
        : "Hay más variables, desplázate";
    aviso.onclick = () => {
        const destino = ocultas[0];
        lista.scrollTo({ top: destino ? destino.offsetTop - lista.offsetTop : lista.scrollHeight, behavior: "smooth" });
    };
}
document.getElementById("elementosLista").addEventListener("scroll", actualizarAvisoMas, { passive: true });
window.addEventListener("resize", actualizarAvisoMas);

// Alto mínimo de la lista de variables: el título de la primera sección (si hay) y 2 filas de recuadros completas
function minimoListaElementos(lista) {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const recuadro = lista.querySelector(".elemento-recuadro");
    if (!recuadro) return 7 * rem;
    const separador = lista.querySelector(".elementos-separador");
    const rejilla = recuadro.parentElement;
    const hueco = parseFloat(getComputedStyle(rejilla).rowGap) || 0;
    let alto = 2 * recuadro.getBoundingClientRect().height + hueco + 6;
    if (separador) {
        const estilo = getComputedStyle(separador);
        alto += separador.getBoundingClientRect().height + parseFloat(estilo.marginTop) + parseFloat(estilo.marginBottom);
    }
    return Math.ceil(alto);
}

function ajustarAltoEditorMetrica() {
    const editor = document.getElementById("editorMetrica");
    const lista = document.getElementById("elementosLista");
    const ecuacion = document.getElementById("metEcuacion");
    lista.style.maxHeight = "";
    ecuacion.rows = 5;
    editor.classList.remove("editor-compacto");
    if (editor.hidden || window.innerWidth < 992 || window.innerHeight < 480) { actualizarAvisoMas(); return; }
    const disponible = window.innerHeight - 24;
    const exceso = () => editor.getBoundingClientRect().height - disponible;
    if (exceso() <= 0) { actualizarAvisoMas(); return; }
    // 1. Más compacto: menos espacios, ayudas en una línea y ecuación de 3 líneas
    editor.classList.add("editor-compacto");
    ecuacion.rows = 3;
    // 2. La lista de Disponibles toma solo el alto que queda, pero siempre deja ver 2 filas de recuadros completas
    //    (más el título de su sección si lo hay): nunca una fila cortada a la mitad
    if (exceso() > 0) {
        lista.style.maxHeight = Math.max(minimoListaElementos(lista), Math.floor(lista.getBoundingClientRect().height - exceso())) + "px";
    }
    actualizarAvisoMas();
}
window.addEventListener("resize", () => { if (!document.getElementById("editorMetrica").hidden) ajustarAltoEditorMetrica(); });

// Muestra el resultado (o el error) en un contenedor
function pintarResultado(caja, datos, ok) {
    caja.replaceChildren();
    caja.hidden = false;
    if (!ok) {
        const d = document.createElement("div");
        d.className = "alert alert-danger mb-0";
        d.textContent = datos.mensaje || "No se pudo calcular";
        caja.append(d);
        return;
    }
    const t = document.createElement("table");
    t.className = "table table-sm table-hover align-middle mb-0";
    const encabezado = document.createElement("thead");
    const filaEncabezado = document.createElement("tr");
    ["Elemento", "Tipo", "Valor"].forEach(texto => {
        const th = document.createElement("th");
        th.scope = "col";
        th.textContent = texto;
        filaEncabezado.append(th);
    });
    encabezado.append(filaEncabezado);
    const cuerpo = document.createElement("tbody");
    const agregarFila = (nombre, tipo, valor, destacada = false) => {
        const fila = document.createElement("tr");
        if (destacada) fila.className = "table-active fw-semibold";
        [nombre, tipo, numeroEs(valor)].forEach((texto, indice) => {
            const celda = document.createElement("td");
            celda.textContent = texto;
            if (indice === 2) celda.className = "text-end";
            fila.append(celda);
        });
        cuerpo.append(fila);
    };
    datos.detalle.forEach(u => {
        agregarFila(u.nombre, u.tipo === "metrica" ? "Métrica" : "Variable", u.valor);
    });
    agregarFila(document.getElementById("metNombre").value.trim() || "Resultado", "Resultado", datos.resultado, true);
    t.append(encabezado, cuerpo);
    caja.append(t);
}

async function previsualizar(proyectoId, ecuacion) {
    const r = await llamar("/calculos/previsualizar", {
        method: "POST",
        body: JSON.stringify({ proyecto_id: proyectoId, ecuacion })
    });
    if (!r) return null;
    return { ok: r.ok, datos: await r.json() };
}

document.getElementById("btnPrevisualizar").addEventListener("click", async function () {
    const res = await previsualizar(proyectoModal, document.getElementById("metEcuacion").value);
    if (res) pintarResultado(document.getElementById("resultadoPrevia"), res.datos, res.ok);
});

function cerrarEditorMetrica() {
    document.getElementById("editorMetrica").hidden = true;
    document.getElementById("panelRectificar").hidden = true;
    document.getElementById("resultadoPrevia").replaceChildren();
    document.getElementById("resultadoPrevia").hidden = true;
    document.getElementById("metGrupoGlobal").value = "";
    actualizarCampoGrupoGlobal();
    editandoMetricaId = null;
    nombreTablaMetrica = "";
}

document.getElementById("btnCancelarMetrica").addEventListener("click", cerrarEditorMetrica);
document.getElementById("btnCancelarMetricaPie").addEventListener("click", cerrarEditorMetrica);

async function guardarMetrica() {
    const editando = editandoMetricaId !== null;
    const grupoGlobal = document.getElementById("metGrupoGlobal").value;
    if (!grupoGlobal) {
        mostrarToast("Selecciona un grupo para la métrica.", "aviso");
        document.getElementById("metGrupoGlobal").focus();
        return;
    }

    const respuesta = await llamar(editando ? "/calculos/" + editandoMetricaId : "/calculos", {
        method: editando ? "PUT" : "POST",
        body: JSON.stringify({
            proyecto_id: proyectoModal,
            nombre: document.getElementById("metNombre").value,
            nombre_tabla: nombreTablaMetrica || nombreTablaDesdeMetrica(document.getElementById("metNombre").value),
            ecuacion: document.getElementById("metEcuacion").value,
            descripcion: document.getElementById("metDescripcion").value,
            capa: Number(document.getElementById("metCapa").value),
            grupo_global_id: grupoGlobal
        })
    });
    if (!respuesta) return;

    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudo guardar la métrica"), "error");
        return;
    }

    cerrarEditorMetrica();
    mostrarToast("Borrador guardado. Usa \"Rectificar y enviar\" cuando esté listo", "exito");
    cargarCalculos();
}

// ----- Rectificar y previsualizar antes de enviar -----
let rectificando = null;
let resultadoRect = null;

function pintarVistaRectificar() {
    const caja = document.getElementById("recVista");
    caja.replaceChildren();
    if (!resultadoRect || !resultadoRect.ok) {
        pintarResultado(caja, resultadoRect ? resultadoRect.datos : { mensaje: "No se pudo calcular" }, false);
        return;
    }
    const { resultado, detalle } = resultadoRect.datos;
    const formato = document.querySelector('input[name="recFormato"]:checked').value;

    if (formato === "texto") {
        const pre = document.createElement("pre");
        pre.className = "mb-0";
        pre.textContent = detalle.map(u => "  " + u.nombre + " = " + numeroEs(u.valor)).join("\n") +
            "\n  " + rectificando.nombre + " = " + numeroEs(resultado);
        caja.append(pre);
    } else {
        const t = document.createElement("table");
        t.className = "table table-sm mb-0";
        const cab = document.createElement("thead");
        cab.innerHTML = "<tr><th>Concepto</th><th>Tipo</th><th class=\"text-end\">Valor</th></tr>";
        const cuerpo = document.createElement("tbody");
        const fila = (a, b, c, clase) => {
            const tr = document.createElement("tr");
            if (clase) tr.className = clase;
            [a, b, c].forEach((x, i) => { const td = document.createElement("td"); td.textContent = x; if (i === 2) td.className = "text-end"; tr.append(td); });
            cuerpo.append(tr);
        };
        detalle.forEach(u => fila(u.nombre, u.tipo === "metrica" ? "Métrica" : "Variable", numeroEs(u.valor)));
        fila(rectificando.nombre, "Resultado", numeroEs(resultado), "table-active fw-semibold");
        t.append(cab, cuerpo);
        caja.append(t);
    }
}

async function abrirRectificar(m) {
    rectificando = m;
    document.getElementById("recProyecto").textContent = m.proyecto_nombre;
    document.getElementById("recNombre").textContent = m.nombre;
    document.getElementById("recTipoResultado").textContent =
        (nivelesDetalle[m.capa] || nivelesDetalle[2]) + " · se suma en el grupo " + (m.grupo_global_nombre || "seleccionado") +
        (Number(m.capa) === 3 ? " (también se ve en el detalle de su iniciativa)" : "");
    document.getElementById("recEcuacion").textContent = m.ecuacion;
    asegurarCatalogoPrisma(m.proyecto_id).then(() => pintarAvisoFaltantes("recAvisoFaltantes", datosFaltantesDeMetrica(m)));
    document.getElementById("recTexto").checked = true;
    resultadoRect = await previsualizar(m.proyecto_id, m.ecuacion);
    pintarVistaRectificar();
    document.getElementById("btnEnviarMetrica").disabled = !(resultadoRect && resultadoRect.ok);
    document.getElementById("editorMetrica").hidden = true;
    const revision = document.getElementById("panelRectificar");
    revision.hidden = false;
    mostrarSeccionCompleta(revision);
}

document.querySelectorAll('input[name="recFormato"]').forEach(r => r.addEventListener("change", pintarVistaRectificar));

document.getElementById("btnVolverEditar").addEventListener("click", function () {
    const m = rectificando;
    document.getElementById("panelRectificar").hidden = true;
    abrirMetrica(m);
});

document.getElementById("btnCerrarRectificar").addEventListener("click", function () {
    document.getElementById("panelRectificar").hidden = true;
    rectificando = null;
});

document.getElementById("btnEnviarMetrica").addEventListener("click", async function () {
    const r = await llamar("/calculos/" + rectificando.id + "/enviar", {
        method: "POST",
        body: JSON.stringify({ formato: document.querySelector('input[name="recFormato"]:checked').value })
    });
    if (!r) return;
    if (!r.ok) { mostrarToast(await mensajeError(r, "No se pudo enviar"), "error"); return; }
    document.getElementById("panelRectificar").hidden = true;
    rectificando = null;
    mostrarToast("Métrica enviada: ya está activa", "exito");
    cargarCalculos();
});

// 6. HISTORIALES DE MÉTRICAS (solo las desactivadas)
let historialDatos = [];

function pintarHistorial() {
    const texto = document.getElementById("histTexto").value.trim().toLowerCase();
    const dia = document.getElementById("histFecha").value; // YYYY-MM-DD

    const filas = historialDatos.filter(h =>
        (!texto || [h.nombre, h.grupo_global_nombre, h.desactivada_por].some(x => (x || "").toLowerCase().includes(texto))) &&
        (!dia || (h.desactivada_en && new Date(h.desactivada_en).toLocaleDateString("en-CA") === dia)));

    document.getElementById("cuentaHistorial").textContent = filas.length.toLocaleString("es-CO");
    pintarTabla("tablaHistorial", filas, [
        (h, i) => elementoVariable("span", "admin-numero", i + 1),
        h => celdaMetrica(h),
        h => h.proyecto_nombre,
        h => celdaDestino(h, false),
        h => codigo(h.ecuacion),
        h => fechaConAutor(h.desactivada_en, h.desactivada_por)
    ], h => [
        boton("Activar", "btn-outline-success", () => activarMetrica(h))
    ], puede("metricas.estado"));
}

async function activarMetrica(h) {
    const ok = await confirmar("Activar métrica", "¿Activar de nuevo \"" + h.nombre + "\"? Saldrá del historial.", "Activar");
    if (!ok) return;
    const r = await llamar("/calculos/" + h.id + "/activar", { method: "PATCH" });
    if (!r) return;
    if (!r.ok) { mostrarToast(await mensajeError(r, "No se pudo activar"), "error"); return; }
    mostrarToast("Métrica activada", "exito");
    cargarHistorial();
}

async function cargarHistorial() {
    const respuesta = await llamar("/historial");
    if (!respuesta || !respuesta.ok) return;
    historialDatos = await respuesta.json();
    pintarHistorial();
}

["histTexto", "histFecha"].forEach(id =>
    document.getElementById(id).addEventListener("input", pintarHistorial));

// 7. USUARIOS: ahora viven en su propia página (usuarios.html). Aquí solo se avisa cuántas solicitudes esperan.
function inicialesUsuario(nombre) {
    return String(nombre || "?").trim().split(/\s+/).slice(0, 2)
        .map(parte => parte.charAt(0).toLocaleUpperCase("es"))
        .join("") || "?";
}

async function contarPendientes() {
    const contador = document.getElementById("contadorPendientes");
    if (!contador || !puede("usuarios.gestionar")) return;
    const respuesta = await llamar("/usuarios");
    if (!respuesta || !respuesta.ok) return;
    const pendientes = (await respuesta.json()).filter(u => !u.activo && !u.desactivado).length;
    contador.textContent = pendientes;
    contador.hidden = pendientes === 0;
}

// Resumen de lo que puede hacer el rol, para el perfil
const MODULOS_PERMISO = {
    panel: "consultar el panel", variables: "variables", metricas: "métricas", grupos: "grupos globales",
    tipos_cambio: "tipos de cambio", usuarios: "cuentas", roles: "roles y permisos", actividad: "registro de actividad"
};
function textoPermisos(datos) {
    if (datos.rol === "admin_super") return "Tiene control completo: todos los permisos de MIDAS.";
    const modulos = [...new Set((datos.permisos || []).map(c => c.split(".")[0]).filter(m => MODULOS_PERMISO[m]))]
        .map(m => MODULOS_PERMISO[m]);
    return modulos.length ? "Puede trabajar con: " + modulos.join(", ") + "." : "Puede consultar el Resumen y sus resultados.";
}

// 7c. MI PERFIL
const panelPerfil = document.getElementById("perfil");

function actualizarResumenPerfil(datos) {
    document.getElementById("perfilResumenNombre").textContent = datos.nombre || "";
    document.getElementById("perfilResumenEmail").textContent = datos.email || "";
    document.getElementById("perfilResumenRol").textContent = ETIQUETA_ROL[datos.rol] || datos.rol || "";
    document.getElementById("perfilResumenPermisos").textContent = textoPermisos(datos);
    document.getElementById("perfilIniciales").textContent = inicialesUsuario(datos.nombre);
}

function alternarMenuPerfil(enPerfil) {
    document.body.classList.toggle("modo-perfil", !!enPerfil);
    document.querySelectorAll(".dropdown-menu [data-permiso]").forEach(el => {
        el.hidden = perfilDesdeResumen;
    });
    const btnVolverResumen = document.getElementById("btnVolverResumen");
    if (btnVolverResumen) {
        btnVolverResumen.classList.toggle("d-none", !!enPerfil);
        btnVolverResumen.classList.toggle("d-flex", !enPerfil);
    }
    const btnVolverPanel = document.getElementById("btnVolverPanel");
    if (btnVolverPanel) {
        btnVolverPanel.hidden = false;
        btnVolverPanel.classList.toggle("d-none", !enPerfil);
        btnVolverPanel.classList.toggle("d-flex", !!enPerfil);
    }
}

function mostrarPanelAdministracion() {
    panelPerfil.hidden = true;
    document.getElementById("navAdministracion").hidden = false;
    document.getElementById("encabezadoSeccion").hidden = false;
    document.getElementById("contenidoAdministracion").hidden = false;
    alternarMenuPerfil(false);
}

document.getElementById("btnPerfil").addEventListener("click", async function () {
    const respuesta = await llamar("/yo");
    if (!respuesta) return;
    if (!respuesta.ok) {
        mostrarToast(await mensajeError(respuesta, "No se pudo cargar tu perfil"), "error");
        return;
    }

    const datos = await respuesta.json();
    document.getElementById("perNombre").value = datos.nombre || "";
    document.getElementById("perEmail").value = datos.email || "";
    document.getElementById("perActual").value = "";
    document.getElementById("perNueva").value = "";
    document.getElementById("perConfirmar").value = "";
    actualizarResumenPerfil(datos);

    document.getElementById("navAdministracion").hidden = true;
    document.getElementById("encabezadoSeccion").hidden = true;
    document.getElementById("contenidoAdministracion").hidden = true;
    alternarMenuPerfil(true);
    panelPerfil.hidden = false;
    window.scrollTo(0, 0);
});

if (!puedeVerPanel || window.location.hash === "#perfil") {
    document.getElementById("btnPerfil").click();
}

const volverAResumen = perfilDesdeResumen || !puedeVerPanel;
document.getElementById("btnVolverPanelTexto").textContent = volverAResumen
    ? "Volver al resumen"
    : "Volver al panel";
document.getElementById("btnVolverPanel").addEventListener("click", function (evento) {
    if (volverAResumen) {
        irAlResumenDesdePanel(evento);
        return;
    }
    mostrarPanelAdministracion();
});

document.getElementById("formPerfil").addEventListener("submit", async function (evento) {
    evento.preventDefault();
    const nueva = document.getElementById("perNueva").value;
    const confirmar = document.getElementById("perConfirmar").value;
    if (nueva !== confirmar) {
        mostrarToast("La nueva contraseña y su confirmación no coinciden.", "error");
        document.getElementById("perConfirmar").focus();
        return;
    }
    if (Boolean(nueva) !== Boolean(document.getElementById("perActual").value)) {
        mostrarToast("Para cambiar la contraseña, completa la contraseña actual y la nueva.", "aviso");
        return;
    }

    const emailPerfil = document.getElementById("perEmail").value.trim().toLowerCase();
    if (!emailPerfil.endsWith("@sonda.com")) {
        mostrarToast("El correo debe ser corporativo (@sonda.com)", "error");
        document.getElementById("perEmail").focus();
        return;
    }

    const botonGuardar = document.getElementById("btnGuardarPerfil");
    botonGuardar.disabled = true;
    try {
        const respuesta = await llamar("/perfil", {
            method: "PUT",
            body: JSON.stringify({
                nombre: document.getElementById("perNombre").value,
                email: document.getElementById("perEmail").value,
                passwordActual: document.getElementById("perActual").value,
                passwordNueva: nueva
            })
        });
        if (!respuesta) return;
        if (!respuesta.ok) {
            mostrarToast(await mensajeError(respuesta, "No se pudo guardar el perfil"), "error");
            return;
        }

        const nuevo = await respuesta.json();
        usuario.nombre = nuevo.nombre;
        usuario.rol = nuevo.rol;
        sessionStorage.setItem("usuario", JSON.stringify(usuario));
        pintarQuien();
        actualizarResumenPerfil(nuevo);
        document.getElementById("perActual").value = "";
        document.getElementById("perNueva").value = "";
        document.getElementById("perConfirmar").value = "";
        mostrarToast("Cambios del perfil guardados.", "exito");
    } catch (error) {
        mostrarToast("No se pudieron guardar los cambios del perfil.", "error");
    } finally {
        botonGuardar.disabled = false;
    }
});

function nombreMesComparacion(mes, anio) {
    const nombre = new Date(anio, mes - 1, 1).toLocaleDateString("es-CO", { month: "short", year: "numeric" });
    return nombre.charAt(0).toLocaleUpperCase("es") + nombre.slice(1);
}

function mostrarRetroComparacionMensual(texto = "", tipo = "info") {
    const retro = document.getElementById("retroComparacionMensual");
    if (!retro) return;
    retro.textContent = texto || "";
    if (texto) retro.dataset.tipo = tipo;
    else retro.removeAttribute("data-tipo");
}

// Llena el selector con las monedas que MIDAS conoce y deja la que se eligió en el Resumen
async function cargarMonedasComparacion() {
    const selector = document.getElementById("monedaComparacion");
    if (!selector || selector.dataset.cargado) return;
    const respuesta = await llamar("/tipos-cambio").catch(() => null);
    if (!respuesta || !respuesta.ok) return;
    const { tasas } = await respuesta.json();
    selector.replaceChildren(...Object.keys(tasas).sort((a, b) => (a === "USD" ? -1 : b === "USD" ? 1 : a.localeCompare(b)))
        .map(codigo => new Option(codigo === "USD" ? "USD (dólar)" : codigo, codigo)));
    const guardada = localStorage.getItem("midas.moneda");
    selector.value = tasas[guardada] ? guardada : "USD";
    selector.dataset.cargado = "true";
}

function prepararComparacionMensual() {
    cargarMonedasComparacion();
    const contenedor = document.getElementById("comparacionMensualTabla");
    if (contenedor && !contenedor.dataset.cargado) {
        mostrarRetroComparacionMensual("Elige hasta qué mes consultar y pulsa Consultar.", "info");
    }
}

// Los montos de la comparación llevan hasta 2 decimales (numeroEs, con 6, es para las ecuaciones)
const numeroMonto = n => Number(n).toLocaleString("es-CO", { maximumFractionDigits: 2 });

function valorGrupoEn(resultado, grupoId) {
    const item = resultado && (resultado.valores || []).find(valor => valor.grupo_id === grupoId);
    return item && item.valor !== null && item.metricas_con_error === 0 ? Number(item.valor) : null;
}

function celdaVariacion(valor, anterior) {
    const nota = document.createElement("small");
    nota.className = "comparacion-mensual-cobertura-mes comparacion-mensual-diferencia";
    if (valor === null || anterior === null) {
        nota.textContent = "Sin comparación";
        return nota;
    }
    const diferencia = valor - anterior;
    nota.dataset.direccion = diferencia > 0 ? "sube" : diferencia < 0 ? "baja" : "igual";
    nota.textContent = anterior === 0
        ? (diferencia === 0 ? "Sin cambio" : (diferencia > 0 ? "+" : "") + numeroEs(diferencia))
        : (diferencia > 0 ? "+" : "") + numeroEs(Math.round(diferencia / Math.abs(anterior) * 1000) / 10) + " %";
    return nota;
}

function dibujarComparacionMensual(datos) {
    const contenedor = document.getElementById("comparacionMensualTabla");
    contenedor.replaceChildren();
    if (!datos.grupos.length) {
        mostrarRetroComparacionMensual("No hay métricas activas asignadas a grupos en este nivel de detalle.", "warn");
        return;
    }
    const primero = datos.resultados[0];
    const ultimo = datos.resultados[datos.resultados.length - 1];
    mostrarRetroComparacionMensual("Desde " + nombreMesComparacion(primero.mes, primero.anio) + " hasta " +
        nombreMesComparacion(ultimo.mes, ultimo.anio) + ". Cada mes se compara con el anterior; la última columna, con " +
        nombreMesComparacion(datos.base.mes, datos.base.anio) + "." +
        (datos.moneda && datos.moneda !== "USD" ? " Ahorro en " + datos.moneda + " con la tasa de cada mes." : ""), "ok");

    const tabla = document.createElement("table");
    tabla.className = "table table-dark table-hover align-middle comparacion-mensual-tabla";
    const encabezado = document.createElement("thead");
    const filaEncabezado = document.createElement("tr");
    const otraMoneda = datos.moneda && datos.moneda !== "USD";
    ["Grupo", ...datos.resultados.map(r => nombreMesComparacion(r.mes, r.anio)), "Cambio en " + datos.meses + (datos.meses === 1 ? " mes" : " meses")]
        .forEach((titulo, indice) => {
            const th = document.createElement("th");
            th.scope = "col";
            th.textContent = titulo;
            // Bajo cada mes, la tasa con la que se convirtió su ahorro
            const resultado = datos.resultados[indice - 1];
            if (otraMoneda && resultado) {
                th.append(elementoVariable("small", "comparacion-mensual-grupo-descripcion",
                    "1 USD = " + numeroEs(Math.round(resultado.tasa * 100) / 100) + " " + datos.moneda +
                    (resultado.tasa_fuente === "vigente" ? " (sin historial: tasa actual)" : "")));
            }
            filaEncabezado.append(th);
        });
    encabezado.append(filaEncabezado);

    const cuerpo = document.createElement("tbody");
    datos.grupos.forEach(grupo => {
        const fila = document.createElement("tr");
        const nombre = document.createElement("th");
        nombre.scope = "row";
        nombre.textContent = grupo.nombre;
        if (grupo.descripcion) nombre.append(elementoVariable("small", "comparacion-mensual-grupo-descripcion", grupo.descripcion));
        fila.append(nombre);

        let anterior = valorGrupoEn(datos.base, grupo.id);
        datos.resultados.forEach(resultado => {
            const valor = valorGrupoEn(resultado, grupo.id);
            const td = document.createElement("td");
            td.append(elementoVariable("span", "comparacion-mensual-valor" + (valor === null ? " text-warning" : ""),
                valor === null ? "Sin datos" : numeroMonto(valor)), celdaVariacion(valor, anterior));
            fila.append(td);
            anterior = valor;
        });
        const total = document.createElement("td");
        total.append(celdaVariacion(valorGrupoEn(ultimo, grupo.id), valorGrupoEn(datos.base, grupo.id)));
        fila.append(total);
        cuerpo.append(fila);
    });
    tabla.append(encabezado, cuerpo);
    contenedor.append(tabla);
    contenedor.dataset.cargado = "true";
}

let generacionComparacionMensual = 0;

async function cargarComparacionMensual() {
    const generacion = ++generacionComparacionMensual;
    const boton = document.getElementById("btnCargarComparacionMensual");
    const hasta = document.getElementById("hastaComparacion");
    const contenedor = document.getElementById("comparacionMensualTabla");
    if (!hasta.value || hasta.value > hasta.max) {
        mostrarRetroComparacionMensual("Elige un mes hasta " + hasta.max + " como máximo.", "error");
        return;
    }
    const nivel = document.getElementById("nivelComparacion").value;
    boton.disabled = true;
    mostrarRetroComparacionMensual("Calculando…", "info");
    try {
        const respuesta = await llamar("/dashboard/evolucion-mensual?hasta=" + encodeURIComponent(hasta.value) +
            "&meses=" + encodeURIComponent(document.getElementById("mesesComparacion").value) +
            "&moneda=" + encodeURIComponent(document.getElementById("monedaComparacion").value) +
            (nivel ? "&capa=" + nivel : ""));
        if (generacion !== generacionComparacionMensual) return;
        if (!respuesta) {
            mostrarRetroComparacionMensual("No se pudo conectar con el servidor de MIDAS.", "error");
            return;
        }
        if (!respuesta.ok) {
            mostrarRetroComparacionMensual(await mensajeError(respuesta, "No se pudo cargar la evolución mensual."), "error");
            return;
        }
        contenedor.replaceChildren();
        dibujarComparacionMensual(await respuesta.json());
        // Baja hasta el resultado (el mensaje con el período y la tabla) cuando la página ya se acomodó
        requestAnimationFrame(() => requestAnimationFrame(() => {
            const retro = document.getElementById("retroComparacionMensual");
            const arriba = retro.getBoundingClientRect().top + window.scrollY - 12;
            window.scrollTo({ top: Math.max(0, arriba), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        }));
    } catch (error) {
        console.error("No se pudo cargar la evolución mensual:", error);
        if (generacion === generacionComparacionMensual) mostrarRetroComparacionMensual("Ocurrió un error al calcular. Intenta de nuevo.", "error");
    } finally {
        if (generacion === generacionComparacionMensual) boton.disabled = false;
    }
}

(function inicializarComparacionMensual() {
    const form = document.getElementById("formComparacionMensual");
    if (!form) return;
    const hoy = new Date();
    const mesActual = hoy.getFullYear() + "-" + String(hoy.getMonth() + 1).padStart(2, "0");
    const hasta = document.getElementById("hastaComparacion");
    hasta.max = mesActual;
    hasta.value = mesActual;
    form.addEventListener("submit", evento => {
        evento.preventDefault();
        cargarComparacionMensual();
    });
})();

// 8. Pestañas: cada una carga sus datos al mostrarse
const CARGADORES = {
    "#panel-variables": cargarVariables,
    "#panel-calculos": cargarCalculos,
    "#panel-grupos": cargarGruposGlobales,
    "#panel-comparacion-mensual": () => prepararComparacionMensual(),
    "#panel-metricas": cargarCalculos,
    "#panel-historial": cargarHistorial
};

// Al salir de Variables, Cálculos o Comparación mensual, la sección vuelve a como estaba al entrar por primera vez:
// editores cerrados, filtros vacíos y sin resultados anteriores. Al volver se cargan los datos de nuevo.
const comparacionInicial = {
    meses: document.getElementById("mesesComparacion")?.value,
    nivel: document.getElementById("nivelComparacion")?.value
};
const REINICIOS = {
    "#panel-variables": () => {
        cerrarEditorVariable();
    },
    "#panel-calculos": () => {
        cerrarEditorMetrica();
        document.getElementById("selProyecto").value = "";
        document.getElementById("buscarMetrica").value = "";
        document.getElementById("buscarElemento").value = "";
        pintarCalculos();
    },
    "#panel-comparacion-mensual": () => {
        generacionComparacionMensual++; // descarta una consulta que siga en camino
        const hasta = document.getElementById("hastaComparacion");
        hasta.value = hasta.max;
        document.getElementById("mesesComparacion").value = comparacionInicial.meses;
        document.getElementById("nivelComparacion").value = comparacionInicial.nivel;
        document.getElementById("btnCargarComparacionMensual").disabled = false;
        const contenedor = document.getElementById("comparacionMensualTabla");
        contenedor.replaceChildren();
        delete contenedor.dataset.cargado;
        mostrarRetroComparacionMensual("");
    }
};

document.querySelectorAll('[data-bs-toggle="tab"]').forEach(boton => {
    boton.addEventListener("hidden.bs.tab", function (evento) {
        const reiniciar = REINICIOS[evento.target.getAttribute("data-bs-target")];
        if (reiniciar) reiniciar();
    });
    boton.addEventListener("click", function () {
        bootstrap.Tab.getOrCreateInstance(boton).show();
    });
    boton.addEventListener("shown.bs.tab", function (evento) {
        // El encabezado muestra el título de la sección elegida
        if (evento.target.dataset.titulo) {
            document.getElementById("tituloSeccion").textContent = evento.target.dataset.titulo;
            document.getElementById("subtituloSeccion").textContent = evento.target.dataset.sub || "";
        }
        const cargar = CARGADORES[evento.target.getAttribute("data-bs-target")];
        if (cargar) cargar();
    });
});

// 9. Botones de los modales (los de "agregar" solo existen si tu rol lo permite)
document.getElementById("btnNuevaVariable")?.addEventListener("click", () => abrirVariable(null));
document.getElementById("btnCancelarVariable")?.addEventListener("click", cerrarEditorVariable);
document.getElementById("btnCancelarVariableSec")?.addEventListener("click", cerrarEditorVariable);
document.getElementById("btnNuevaMetrica")?.addEventListener("click", () => abrirMetrica(null));

document.getElementById("btnGuardarVariable").addEventListener("click", guardarVariable);
document.getElementById("btnGuardarMetrica").addEventListener("click", guardarMetrica);
document.getElementById("formGrupoGlobal")?.addEventListener("submit", guardarGrupoGlobal);
document.getElementById("btnNuevoGrupoGlobal")?.addEventListener("click", () => abrirGrupoGlobal(null));
document.getElementById("btnCancelarGrupoGlobal")?.addEventListener("click", cerrarEditorGrupoGlobal);


// 10. Vigilar la sesión
// Si te cambian el rol o los permisos de tu rol, la pantalla se recarga sola con los permisos nuevos.
// Si desactivan o eliminan tu cuenta, llamar() recibe un 401 y cierra la sesión.
async function revisarRol() {
    if (revisandoRol) return;
    revisandoRol = true;

    try {
        const respuesta = await llamar("/yo");
        if (!respuesta || !respuesta.ok) return;

        const actual = await respuesta.json();

        const permisosIguales = JSON.stringify([...(actual.permisos || [])].sort()) ===
            JSON.stringify([...(usuario.permisos || [])].sort());
        if (actual.rol !== usuario.rol || actual.nombre !== usuario.nombre || !permisosIguales) {
            if (actual.rol !== usuario.rol) {
                sessionStorage.setItem("avisoRol", "Tu rol cambió a " + (ETIQUETA_ROL[actual.rol] || actual.rol));
            } else if (!permisosIguales && usuario.permisos) {
                sessionStorage.setItem("avisoRol", "Los permisos de tu rol cambiaron");
            }
            sessionStorage.setItem("usuario", JSON.stringify({
                id: actual.id,
                nombre: actual.nombre,
                rol: actual.rol,
                permisos: actual.permisos || []
            }));
            window.location.reload();
        }
    } finally {
        revisandoRol = false;
    }
}

// Revisa periódicamente y también al volver a la pestaña o ventana.
setInterval(function () { if (!document.hidden) revisarRol(); }, 30000);
document.addEventListener("visibilitychange", function () { if (!document.hidden) revisarRol(); });
window.addEventListener("focus", revisarRol);

// 11. Carga primero los datos necesarios para la pestaña visible.
Promise.all([cargarProyectos(), cargarVariables()]).then(function () {
    revisarRol();

    // Tras una recarga por cambio de rol, se avisa en una tarjeta
    const aviso = sessionStorage.getItem("avisoRol");
    if (aviso) {
        sessionStorage.removeItem("avisoRol");
        mostrarToast(aviso, "aviso");
    }
    contarPendientes();
});

// En pantallas angostas las tablas se ven como tarjetas: cada celda lleva el nombre de su columna
function etiquetarTablaAdmin(cuerpo) {
    const titulos = [...cuerpo.closest("table").querySelectorAll("thead th")].map(th => th.textContent.trim());
    cuerpo.querySelectorAll(":scope > tr").forEach(fila => [...fila.children].forEach((celda, i) => {
        if (titulos[i] && celda.dataset.etiqueta !== titulos[i]) celda.dataset.etiqueta = titulos[i];
    }));
}
document.querySelectorAll(".vista-admin .table-responsive > table > tbody").forEach(cuerpo => {
    etiquetarTablaAdmin(cuerpo);
    new MutationObserver(() => etiquetarTablaAdmin(cuerpo)).observe(cuerpo, { childList: true });
});

// ---------- Recuadro principal de cada sección del alto de la pantalla ----------
// En computador y tablet, el último recuadro con tabla de la sección abierta llega justo hasta el borde
// de abajo de la pantalla (con su borde visible). Si su contenido no cabe, se desplaza por dentro.
(function ajustarRecuadroAdmin() {
    const CLASE = "admin-panel-ajustado";
    let pendiente = false;
    // Niveles de compactación: se prueba del más holgado al más compacto hasta que todo quepa sin desplazarse
    const NIVELES = ["", "admin-denso", "admin-denso admin-denso-2", "admin-denso admin-denso-2 admin-denso-3",
        "admin-denso admin-denso-2 admin-denso-3 admin-denso-4"];
    const TODOS = ["admin-denso", "admin-denso-2", "admin-denso-3", "admin-denso-4"];
    const ajustar = () => {
        pendiente = false;
        // Mientras se prueba cada nivel la página se acorta un instante: se guarda dónde estaba para volver ahí
        const scrollAntes = window.scrollY;
        try { ajustarRecuadro(); }
        finally { if (Math.abs(window.scrollY - scrollAntes) > 1) window.scrollTo({ top: scrollAntes, behavior: "instant" }); }
    };
    const ajustarRecuadro = () => {
        document.querySelectorAll("." + CLASE).forEach(p => { p.classList.remove(CLASE, "admin-panel-desplaza"); p.style.maxHeight = ""; p.style.height = ""; p.style.minHeight = ""; });
        document.querySelectorAll("[data-alto-ajustado]").forEach(f => { f.style.height = ""; f.style.paddingBlock = ""; f.removeAttribute("data-alto-ajustado"); });
        document.body.classList.remove(...TODOS);
        if (window.innerWidth < 768 || window.innerHeight < 420) return;
        const pestana = document.querySelector("#contenidoAdministracion > .tab-pane.active");
        if (!pestana) return;
        // Con el editor de métricas o la revisión abiertos no se compacta nada: cambiaría la posición del editor
        // mientras la página baja hasta él y quedaría cortado
        if (pestana.querySelector("#editorMetrica:not([hidden]), #panelRectificar:not([hidden])")) return;
        const recuadros = [...pestana.querySelectorAll(":scope > .admin-panel")]
            .filter(p => !p.hidden && p.offsetParent !== null && p.querySelector("table"));
        const recuadro = recuadros[recuadros.length - 1];
        if (!recuadro) return;
        // Métricas activas: tantas filas por página como quepan en el recuadro, sin hueco ni desplazamiento
        const tablaMetricas = recuadro.querySelector("#tablaMetActivas");
        if (tablaMetricas) {
            document.body.classList.add("admin-denso"); // filas de dos líneas: caben más por página
            const arriba = recuadro.getBoundingClientRect().top + window.scrollY;
            const libre = Math.floor(window.innerHeight - arriba - 14);
            const cuerpo = tablaMetricas.tagName === "TBODY" ? tablaMetricas : tablaMetricas.querySelector("tbody");
            const filas = cuerpo ? [...cuerpo.rows] : [];
            if (libre >= 200 && filas.length && cuerpo) {
                const altoFila = cuerpo.getBoundingClientRect().height / filas.length;
                const fijo = recuadro.getBoundingClientRect().height - cuerpo.getBoundingClientRect().height;
                const caben = Math.max(3, Math.min(40, Math.floor((libre - fijo) / altoFila)));
                const hayMas = Number(document.getElementById("totalPaginasMetricas")?.textContent || 1) > 1;
                if (caben !== METRICAS_ACTIVAS_POR_PAGINA && (hayMas || caben < METRICAS_ACTIVAS_POR_PAGINA)) {
                    const primera = (paginaMetricasActivas - 1) * METRICAS_ACTIVAS_POR_PAGINA;
                    METRICAS_ACTIVAS_POR_PAGINA = caben;
                    paginaMetricasActivas = Math.floor(primera / caben) + 1;
                    pintarMetricasActivas(); // vuelve a llamar a este ajuste con las filas nuevas
                    return;
                }
                recuadro.classList.add(CLASE);
                // Lo que sobra (menos de una fila) se reparte entre las filas: llega justo al borde de abajo
                const sobra = libre - recuadro.scrollHeight;
                if (sobra > 0) filas.forEach(fila => { fila.style.height = Math.floor(fila.getBoundingClientRect().height + sobra / filas.length) + "px"; fila.dataset.altoAjustado = ""; });
                recuadro.style.maxHeight = ""; recuadro.style.minHeight = libre + "px"; // mínimo, no fijo: nunca recorta la paginación
            }
            return;
        }
        // Un editor abierto (agregar o editar) no se compacta: se desplaza dentro del recuadro
        const conEditor = Boolean(recuadro.querySelector(".admin-editor:not([hidden])"));
        // Texto completo al pasar el mouse en lo que se recorta en modo compacto
        recuadro.querySelectorAll(".metrica-detalle, td[data-etiqueta=\"Proyecto\"], td[data-etiqueta=\"Ecuación\"] code").forEach(e => { if (!e.title) e.title = e.textContent.trim(); });
        for (const nivel of conEditor ? [""] : NIVELES) {
            document.body.classList.remove(...TODOS);
            if (nivel) document.body.classList.add(...nivel.split(" "));
            recuadro.classList.remove(CLASE);
            recuadro.style.maxHeight = "";
            const arriba = recuadro.getBoundingClientRect().top + window.scrollY;
            const libre = Math.floor(window.innerHeight - arriba - 14);
            if (libre < 200) continue;
            // Alto máximo, no fijo: el recuadro termina donde termina su contenido (sin espacio vacío)
            recuadro.style.maxHeight = libre + "px";
            recuadro.classList.add(CLASE);
            if (recuadro.scrollHeight <= recuadro.clientHeight + 1) {
                // Lo que sobra se reparte entre las filas: el recuadro llega justo al borde de abajo, sin franja vacía
                // Los subtítulos (Activas, Desactivadas) reciben el doble que cada fila, con tope para no exagerar
                let sobra = libre - recuadro.scrollHeight;
                const visibles = sel => [...recuadro.querySelectorAll(sel)].filter(e => e.offsetParent !== null);
                const filas = visibles("tbody tr");
                const subtitulos = visibles(".admin-subtitulo");
                if (sobra > 0 && (filas.length || subtitulos.length)) {
                    const parte = sobra / (filas.length + 2 * subtitulos.length);
                    const paraSubtitulo = Math.floor(Math.min(18, parte * 2) / 2) * 2;
                    subtitulos.forEach(e => {
                        const estilo = getComputedStyle(e);
                        const mitad = paraSubtitulo / 2;
                        e.style.paddingBlock = (parseFloat(estilo.paddingTop) + mitad) + "px " + (parseFloat(estilo.paddingBottom) + mitad) + "px";
                        e.dataset.altoAjustado = "";
                    });
                    sobra -= paraSubtitulo * subtitulos.length;
                    if (filas.length && sobra > 0) {
                        const paraFila = Math.floor(Math.min(14, sobra / filas.length));
                        filas.forEach(f => { f.style.height = Math.floor(f.getBoundingClientRect().height + paraFila) + "px"; f.dataset.altoAjustado = ""; });
                    }
                }
                // Con pocas filas, el recuadro igual llega al borde de abajo (sin franja oscura debajo)
                recuadro.style.maxHeight = ""; recuadro.style.minHeight = libre + "px"; // mínimo, no fijo: nunca recorta la paginación
                return;
            }
        }
        // No cabe ni compactado: se ve normal y la página baja como siempre (sin desplazamiento dentro de la tabla)
        document.body.classList.remove(...TODOS);
        recuadro.style.maxHeight = "";
        recuadro.classList.remove(CLASE);
    };
    const programar = () => { if (!pendiente) { pendiente = true; requestAnimationFrame(ajustar); } };
    window.addEventListener("resize", programar);
    document.addEventListener("shown.bs.tab", programar);
    const contenido = document.getElementById("contenidoAdministracion");
    // Clases que pone y quita el propio ajuste: sus cambios no deben volver a dispararlo
    const PROPIAS = [CLASE, "admin-panel-desplaza"];
    const sinPropias = clases => String(clases || "").split(/\s+/).filter(c => c && !PROPIAS.includes(c)).sort().join(" ");
    if (contenido) new MutationObserver(mutaciones => {
        // Solo cambios de contenido o de visibilidad, no los del propio ajuste. Ojo: classList.remove de una clase que
        // no está también genera un aviso (sin cambio real); antes eso hacía que el ajuste se repitiera sin fin
        // y la página volvía arriba sin dejar bajar.
        if (mutaciones.some(m => m.type === "childList" || m.attributeName === "hidden" ||
            m.attributeName === "class" && sinPropias(m.oldValue) !== sinPropias(m.target.className))) programar();
    }).observe(contenido, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class"], attributeOldValue: true });
    programar();
})();
