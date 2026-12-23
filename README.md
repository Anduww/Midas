# MIDAS

## Contexto y alcance

MIDAS es el panel de Sonda que mide el ahorro de las iniciativas de automatización. Lee los proyectos y resultados de la **API de PRISMA** (solo lectura), calcula métricas definidas por ecuaciones y las muestra en vistas por nivel de detalle: **anual**, **global**, **por iniciativa** y **por ejecución**. Convierte el ahorro a la moneda de cada país con el tipo de cambio de cada mes y entrega una API de informes (JSON y CSV). La interfaz está en español, inglés y portugués.

**Estado actual:** en uso en desarrollo y en Docker. La integración con PRISMA es por su API (la sincronización corre cada 24 h y al implementar un proyecto). Power BI todavía no está conectado a MIDAS.

**Tecnologías:**

| Capa | Tecnología |
|---|---|
| Backend | Node.js 22 (imagen `node:22-alpine`) y Express |
| Base de datos | PostgreSQL (`pg`) |
| Frontend | HTML, CSS y JavaScript plano, sin build (Bootstrap Icons) |
| Origen de datos | API de PRISMA, con copia local en tablas `prisma_*` |
| Despliegue | Docker y Docker Compose (siempre) |

## Instalación y puesta en marcha

MIDAS se ejecuta siempre en Docker: dos contenedores, `midas-web` (backend y frontend, puerto 3000) y `midas-db` (PostgreSQL de MIDAS).

**Requisitos:** Docker con Compose y el PRISMA local levantado antes (MIDAS se une a su red `prisma-local_default`; si no existe, Compose se detiene).

**Variables de entorno.** Ningún archivo con valores reales se sube a Git.

| Archivo | Variable | Para qué |
|---|---|---|
| `.env` | `MIDAS_DB_PASSWORD` | Contraseña de la base de MIDAS (obligatoria). |
| `.env` | `MIDAS_PUERTO`, `MIDAS_DB`, `MIDAS_DB_USER` | Opcionales: puerto (3000), base (`dashboard_db`) y usuario (`postgres`). |
| `.env.docker` | `JWT_SECRET` | Secreto de la sesión; aleatorio y de al menos 32 caracteres. |
| `.env.docker` | `JWT_EXPIRES` | Vida de la sesión (por defecto `4h`). |
| `.env.docker` | `PRISMA_API_TOKEN`, `PRISMA_SYNC_HABILITADA` | Lectura de la API de PRISMA (apagada por defecto). |
| `.env.docker` | `PRISMA_DB_*` | Copia de solo lectura de la base de PRISMA, si se usa. |
| `.env.docker` | `TIPOS_CAMBIO_AUTOMATICO`, `TIPOS_CAMBIO_API_URL` | Tipos de cambio leídos de una API cada mes. |
| `.env.docker` | `COOKIE_SECURE`, `TRUST_PROXY`, `CORS_ORIGENES` | Cookie de sesión con HTTPS y orígenes permitidos. |

`docker-compose.yml` ya fija la conexión entre contenedores (`DB_HOST=midas-db` y la URL de la API de PRISMA). La plantilla es `.env.docker.example`.

**Primera puesta en marcha:**

```powershell
Copy-Item .env.docker.example .env.docker    # completa los valores
Set-Content .env "MIDAS_DB_PASSWORD=una-clave-larga"
docker compose up -d --build                 # midas-web y midas-db
docker cp database/schema.sql midas-midas-db-1:/tmp/schema.sql
docker exec midas-midas-db-1 psql -U postgres -d dashboard_db -f /tmp/schema.sql   # crea las tablas (solo la primera vez)
docker exec -it midas-midas-web-1 npm run crear-usuario                            # crea el primer administrador
```

Abre `http://localhost:3000` e inicia sesión.

**Comandos de mantenimiento** (solo para quien administra el servidor; MIDAS no los necesita para funcionar: los contenedores se reinician solos y la sincronización con PRISMA, los tipos de cambio y el cierre de cada mes son automáticos):

| Para | Comando |
|---|---|
| Aplicar un cambio de código (la imagen **copia** `backend/` y `frontend/`) | `docker compose up -d --build midas-web` |
| Ver los logs | `docker compose logs -f midas-web` |
| Detener / volver a iniciar | `docker compose stop` / `docker compose start` |
| Consultar la base | `docker exec -it midas-midas-db-1 psql -U postgres -d dashboard_db` |

Los datos de la base viven en el volumen `pgdata` y sobreviven a las reconstrucciones. Los logs del sistema y de auditoría se copian a `logs/`.

## Uso básico

1. Abre `http://localhost:3000` e inicia sesión. La sesión viaja en una cookie `HttpOnly` y dura 4 horas.
2. **Resumen:** Detalle anual, Detalle global, Detalle por iniciativa y Detalle por ejecución. Los datos suben de la ejecución a la iniciativa y al global.
3. **Panel de administración:** variables, grupos y métricas (borrador, previsualización, activación), usuarios con roles y permisos, tipos de cambio y actividad.

Endpoints principales (todos con sesión; la lista completa está en la [referencia](docs/referencia.md#rutas-de-la-api)):

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/login`, `/logout` | Iniciar y cerrar sesión. |
| `GET` | `/dashboard/resumen` | Resultados del Resumen. |
| `GET` | `/dashboard/ejecuciones?mes=AAAA-MM` | Detalle por ejecución. |
| `GET` | `/api/capas/anual?anio=2026&moneda=COP` | Detalle anual. |
| `GET` | `/api/informes/anual?anio=2026&moneda=CLP&formato=csv` | Informe anual (JSON o CSV). |

Ejemplo para un cliente que no es navegador (Power BI, scripts):

```powershell
$login = Invoke-RestMethod -Method Post -Uri http://localhost:3000/login -ContentType "application/json" -Body '{"email":"usuario@sonda.com","password":"...","cliente":"api"}'
Invoke-WebRequest -Uri "http://localhost:3000/api/informes/anual?anio=2026&moneda=CLP&formato=csv" -Headers @{ Authorization = "Bearer " + $login.token } -OutFile informe-2026.csv
```

Para crear otros usuarios, el administrador usa la página de usuarios del panel; los registros públicos quedan pendientes hasta que alguien los active.

## Arquitectura y estructura

```text
backend/            API Express (app.js) y módulos
  ecuaciones.js       evalúa las fórmulas de las métricas
  capas.js            niveles de detalle y clasificación por categoría
  detalleAnual.js     cierre mensual del Detalle anual
  tiposCambio.js      tipo de cambio de cada mes
  prisma*.js          lectura, sincronización y variables de la API de PRISMA
  informes.js         API de informes (JSON y CSV)
  permisos.js         roles y permisos
  sesion.js           cookie de sesión; bloqueoLogin.js: bloqueo del login
  test/               pruebas automatizadas
frontend/           páginas estáticas (resumen/, admin/, auth/, js/, css/)
database/           schema.sql y scripts de datos
scripts/            utilidades (check-mojibake.js)
docs/               documentación larga
Dockerfile, docker-compose.yml   contenedores midas-web y midas-db
```

Flujo de datos: PRISMA → copia local (`prisma_*`) → ecuaciones de las métricas → detalle por iniciativa → detalle global → detalle anual (cada mes cerrado pasa solo al anual). El detalle de cada ejecución vive el mes en curso; al cerrar el mes se guarda su resultado y se borra el detalle.

## Operación y soporte

**Problemas frecuentes:**

- *`midas-web` no inicia o se reinicia:* mira `docker compose logs midas-web`. Suele faltar una variable de `.env.docker` o `JWT_SECRET` tiene menos de 32 caracteres.
- *Compose dice que falta `MIDAS_DB_PASSWORD` o la red `prisma-local_default`:* crea el archivo `.env` con la contraseña y levanta primero el PRISMA local.
- *No conecta a la base o faltan tablas:* comprueba que `midas-midas-db-1` esté `healthy` (`docker ps`) y que `database/schema.sql` se haya cargado.
- *No aparecen proyectos:* confirma que `PRISMA_API_TOKEN` y `PRISMA_SYNC_HABILITADA=true` estén en `.env.docker` y que el PRISMA local esté arriba.
- *Tras un bloqueo en el login:* 5 fallos seguidos bloquean 1 minuto y el tiempo sube un minuto por fallo; con el 10.º, 1 hora. Reiniciar el servidor lo libera.
- *No ves un cambio de la interfaz:* reconstruye la imagen, sube la versión `?v=` del archivo y refresca con `Ctrl + F5`.

**Documentación más larga:** [referencia detallada](docs/referencia.md) (roles y permisos, ecuaciones, rutas de la API, tipos de cambio, informes, PRISMA y seguridad).

**Soporte:** revisa los logs del sistema en el panel de administración (carpeta `logs/` con Docker). Si no se resuelve, abre un *issue* en el repositorio con el mensaje de error, sin contraseñas ni tokens.

## Contribución y licencia

**Contribución:**

1. Trabaja en una rama (`feat/...`, `fix/...`), no directamente en `main`.
2. Antes de proponer el cambio: `cd backend && npm test` (toda la suite debe pasar; las pruebas no van dentro de la imagen, así que usan el Node.js del equipo de desarrollo) y `node scripts/check-mojibake.js` si tocaste textos con acentos. Guarda los archivos en UTF-8. Reconstruye `midas-web` y comprueba el cambio en `http://localhost:3000`.
3. Todo cambio en cálculos, capas, tipos de cambio, PRISMA, informes o permisos lleva su prueba nueva o actualizada.
4. Convenciones: nombres y comentarios en español, comentarios que explican el porqué; SQL siempre parametrizado; el DOM se construye con `textContent` (nada de `innerHTML` con datos externos); los textos visibles van en `frontend/js/resumen/idiomas.js` en español, inglés y portugués.
5. Commits agrupados, con un mensaje que describa lo modificado. No incluyas contraseñas, claves, `.env`, respaldos ni datos reales: el repositorio es público.

**Licencia:** el repositorio todavía no incluye un archivo `LICENSE`. Mientras no exista, el código no tiene permiso de reutilización: consulta a los responsables del proyecto antes de copiarlo o distribuirlo.
