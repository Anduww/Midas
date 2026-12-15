// Dirección del backend de MIDAS, para todas las páginas.
// Si la página la entrega el propio backend (como en el servidor), es el mismo origen.
// Con Live Server (puerto 5500) o abriendo el archivo directamente, es el puerto 3000 del mismo equipo.
window.MIDAS_API = window.MIDAS_API || (location.protocol === "file:" ? "http://localhost:3000"
    : location.port === "5500" ? location.protocol + "//" + location.hostname + ":3000"
    : location.origin);
