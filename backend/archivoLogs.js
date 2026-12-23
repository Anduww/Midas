// Copia en archivos de texto lo que MIDAS guarda en la auditoría (acciones de los administradores) y en los logs del
// sistema. Un registro por línea, en JSON, en la carpeta logs/ del proyecto (o MIDAS_LOGS_DIR):
//   logs/auditoria-AAAA-MM.log   ·   logs/sistema-AAAA-MM.log
// Un archivo por mes. Si no se puede escribir, se avisa una vez en la consola: nunca rompe la petición.
const fs = require("fs");
const path = require("path");

const CARPETA = process.env.MIDAS_LOGS_DIR || path.join(__dirname, "..", "logs");
let avisado = false;

function escribirRegistro(tipo, registro, ahora = new Date()) {
    const mes = ahora.toISOString().slice(0, 7);
    const linea = JSON.stringify({ fecha: ahora.toISOString(), ...registro }) + "\n";
    const archivo = path.join(CARPETA, tipo + "-" + mes + ".log");
    return fs.promises.mkdir(CARPETA, { recursive: true })
        .then(() => fs.promises.appendFile(archivo, linea, "utf8"))
        .catch(error => {
            if (!avisado) {
                avisado = true;
                console.error("No se pudo escribir el archivo de logs (" + archivo + "):", error.message);
            }
        });
}

module.exports = { escribirRegistro, CARPETA };
