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

**Requisitos:** Docker con Compose. MIDAS lee PRISMA por su API, así que necesita la URL de una instancia de PRISMA y un token LECTOR creado en ella (`PRISMA_API_BASE_URL` y `PRISMA_API_TOKEN` en `.env.docker`).

**Si PRISMA corre en Docker en el mismo equipo**, MIDAS debe unirse a la red de PRISMA. Levanta primero PRISMA y usa, en todos los comandos `docker compose up`, el archivo adicional:

```powershell
docker compose -f docker-compose.yml -f docker-compose.prisma-local.yml up -d --build
# o, una sola vez, para que Compose lo cargue solo:
Copy-Item docker-compose.prisma-local.yml docker-compose.override.yml
```

Con ese archivo, la URL en `.env.docker` es `http://web:5000`. Si PRISMA está en otro servidor, no hace falta nada de esto: se pone su URL y listo.

**Configuración: un solo archivo, `.env.docker`** (no se sube a Git; la plantilla es `.env.docker.example`, con cada variable explicada):

| Variable | Para qué |
|---|---|
| `PORT` | Puerto de la aplicación dentro del contenedor (3000). Se publica como `3000:3000` en `docker-compose.yml`. |
| `PRISMA_API_BASE_URL` | Dirección de la API de PRISMA (la PRISMA local de Docker es `http://web:5000`). |
| `PRISMA_API_TOKEN` | Token LECTOR creado en tu propia instancia de PRISMA; permite a MIDAS leer (solo lectura). |
| `PRISMA_SYNC_HABILITADA` | `true`: MIDAS lee la API de PRISMA al arrancar y cada 24 h. `false`: no lee nada. |
| `JWT_SECRET` | Secreto con el que se firman las sesiones; aleatorio y de al menos 32 caracteres. |
| `JWT_EXPIRES` | Vida de la sesión (por defecto `4h`). |
| `DB_NAME`, `DB_USER` | Nombre y usuario de la base (`dashboard_db` y `postgres`). El servidor (`midas-db`) y el puerto (`5432`) están fijos en `docker-compose.yml`. |
| `DB_PASSWORD` y `POSTGRES_PASSWORD` | Contraseña de la base de MIDAS. **Inventa una y escribe la misma en las dos.** |
| `POSTGRES_USER`, `POSTGRES_DB` | Con qué usuario y nombre se crea la base la primera vez; deben ser iguales a `DB_USER` y `DB_NAME`. |

Las variables opcionales (`COOKIE_SECURE`, `TRUST_PROXY`, `CORS_ORIGENES`, `TIPOS_CAMBIO_*`) vienen comentadas al final de la plantilla.

**La base de datos es tuya y nueva.** MIDAS no se conecta a la base de otra persona: al levantar Docker se crea una base PostgreSQL **vacía** dentro de tu propio Docker (el contenedor `midas-db`) y, solo esa primera vez, carga sola las tablas desde `database/schema.sql`. La contraseña es la que inventes tú en `.env.docker`. Los datos viven en el volumen `pgdata` de tu equipo y sobreviven a las reconstrucciones.

`docker-compose.yml` ya fija la conexión entre contenedores (`DB_HOST=midas-db`).

**Primera puesta en marcha:**

```powershell
Copy-Item .env.docker.example .env.docker    # 1. completa los valores (ver tabla)
docker compose up -d --build                 # 2. levanta midas-web y midas-db (crea la base y sus tablas)
docker compose exec midas-web npm run crear-usuario   # 3. crea el primer administrador
```

Abre `http://localhost:3000` e inicia sesión con ese administrador.

**Datos de acceso y versiones:**

| Qué | Valor |
|---|---|
| Aplicación | `http://localhost:3000` (puerto 3000; entrada en `/auth/login.html`) |
| Base de datos | No se abre al exterior; se consulta con `docker compose exec midas-db psql -U postgres -d dashboard_db` |
| Versiones | Node.js 22 (`midas-web`) y PostgreSQL 18 (`midas-db`) |
| Servicios | `midas-web` y `midas-db` (los nombres de los contenedores dependen de la carpeta; por eso los comandos usan `docker compose exec` y el nombre del servicio) |

**Comandos de mantenimiento** (solo para quien administra el servidor; MIDAS no los necesita para funcionar: los contenedores se reinician solos y la sincronización con PRISMA, los tipos de cambio y el cierre de cada mes son automáticos):

| Para | Comando |
|---|---|
| Aplicar un cambio de código (la imagen **copia** `backend/` y `frontend/`) | `docker compose up -d --build midas-web` |
| Ver los logs | `docker compose logs -f midas-web` |
| Detener / volver a iniciar | `docker compose stop` / `docker compose start` |
| Comprobar que los datos de MIDAS coinciden con los de PRISMA | `docker compose exec midas-web node verificarPrisma.js` (solo lee; termina con error si hay diferencias) |
| Consultar la base | `docker compose exec midas-db psql -U postgres -d dashboard_db` |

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
- *"No such container: midas-midas-web-1":* el nombre del contenedor depende de la carpeta donde esté el proyecto. Usa siempre `docker compose exec midas-web ...` desde esa carpeta. Si también falla, el servicio no está arriba: mira `docker compose ps -a` y `docker compose logs midas-web` (lo habitual es que falte `.env.docker` o la red `prisma-local_default`).
- *Compose dice que la red `prisma-local_default` no existe:* ese error solo sale si usas `docker-compose.prisma-local.yml` (o `docker-compose.override.yml`) sin tener PRISMA local levantado. Si PRISMA está en otro servidor, borra `docker-compose.override.yml`; si es local, levántalo primero (el nombre real de su red se ve con `docker network ls`).
- *`connect ECONNREFUSED ...:5434` (u otro puerto) al crear el usuario o en los logs:* el puerto de la base está fijo en `docker-compose.yml` (`DB_PORT=5432`); si ves otro puerto, es un `docker-compose.yml` desactualizado o un `DB_PORT` heredado en `.env.docker`: bórralo, haz `git pull` y aplica con `docker compose up -d`.
- *No conecta a la base:* comprueba que `midas-db` esté `healthy` (`docker compose ps`) y que `DB_PASSWORD` y `POSTGRES_PASSWORD` sean la misma clave. Si cambiaste la clave después de crear la base, la base conserva la anterior: usa la original, o borra el volumen `pgdata` (se pierden los datos).
- *No aparecen proyectos:* confirma que `PRISMA_API_BASE_URL`, `PRISMA_API_TOKEN` y `PRISMA_SYNC_HABILITADA=true` estén en `.env.docker` y que el PRISMA local esté arriba.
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
