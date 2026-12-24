# MIDAS · Referencia detallada

Documentación larga de MIDAS: instalación paso a paso, roles y permisos, ecuaciones, rutas de la API, tipos de cambio, informes, PRISMA, Docker, seguridad y solución de problemas. El resumen del proyecto está en el [README](../README.md).

Aplicación web para consultar resultados por proyecto y administrar variables y métricas. El proyecto está compuesto por un frontend estático, una API en Node.js/Express y una base de datos PostgreSQL. Puede leer una réplica local de PRISMA, datos sintéticos de demostración o una base PostgreSQL autorizada configurada como solo lectura. La integración vigente con PRISMA es por su API; la conexión directa a su base no debe usarse con datos reales.

> **Estado de integraciones:** Power BI todavía no está conectado a MIDAS. MIDAS puede leer la API de PRISMA (solo lectura, apagada por defecto).

## Contenido

- [Qué hace MIDAS](#qué-hace-midas)
- [Inicio rápido con Docker](#inicio-rápido-con-docker)
- [Requisitos](#requisitos)
- [Instalación local desde cero](#instalación-local-desde-cero)
- [Elegir los datos de PRISMA](#elegir-los-datos-de-prisma)
- [Crear el primer usuario](#crear-el-primer-usuario)
- [Iniciar y abrir MIDAS](#iniciar-y-abrir-midas)
- [Cómo usar la aplicación](#cómo-usar-la-aplicación)
- [Roles y permisos](#roles-y-permisos)
- [Ecuaciones de métricas](#ecuaciones-de-métricas)
- [Rutas de la API](#rutas-de-la-api)
- [Tipos de cambio mensuales](#tipos-de-cambio-mensuales)
- [API de informes](#api-de-informes)
- [Subir MIDAS a un servidor](#subir-midas-a-un-servidor)
- [Power BI, API de PRISMA y Docker](#power-bi-api-de-prisma-y-docker)
- [Seguridad y datos](#seguridad-y-datos)
- [Solución de problemas](#solución-de-problemas)
- [Estructura del proyecto](#estructura-del-proyecto)

## Qué hace MIDAS

- Permite iniciar sesión y administrar usuarios mediante los roles `admin_super`, `admin` y `usuario`.
- Consulta los proyectos implementados y sus datos desde la API de PRISMA. Con la sincronización habilitada solo se muestra lo que devuelve la API, aunque sean cero. La copia de `PRISMA_DB_*` se lista únicamente con la sincronización apagada, y con un aviso.
- Administra variables personalizadas y métricas por proyecto.
- Permite revisar una métrica antes de activarla; las métricas activas aparecen en el Resumen y las desactivadas quedan en el historial.
- Organiza las métricas en grupos: los resultados de un mismo grupo se suman.
- Asigna cada métrica a un nivel de detalle: **detalle anual** (suma de los meses cerrados de cada grupo; el mes pasa solo desde el global y se guarda), **detalle global** (se suma con todas las iniciativas y también se ve en su iniciativa) o **detalle por iniciativa** (solo en su iniciativa).
- Muestra el **Detalle anual** como primera vista del Resumen: gráfico de crecimiento del ahorro, cascada de horas hombre, resultado de cada grupo y totales por grupo, con selección de año y moneda (cada mes se convierte con su propio tipo de cambio).
- Expone los niveles de detalle como una API de solo lectura (`/api/capas`).
- Muestra el Resumen en español, inglés o portugués y convierte el ahorro a la moneda de cada país. Los tipos de cambio se leen automáticamente desde una API al comenzar cada mes y se guardan como el valor de ese mes, que no cambia durante el mes; la página de tipos de cambio conserva el historial de cada mes.
- Entrega una API de informes (`/api/informes`) con totales mensuales y anuales, el detalle por iniciativa, el detalle por ejecución y el historial de tipos de cambio, en JSON o CSV.
- Muestra en el detalle global del Resumen un indicador de horas ahorradas acumuladas por mes (todos los proyectos), con selección de mes.
- Incluye una evolución mensual por grupo hasta el mes que se elija, basada en los datos leídos de la API de PRISMA.
- Registra acciones de administración para consulta por los roles con el permiso de ver la actividad (por defecto, `admin_super`).

Los valores que se pueden calcular dependen de los datos que entregue la API de PRISMA. Si falta un dato de origen o una métrica no se puede evaluar, la aplicación lo indica; no debe interpretarse un dato ausente como cero.

## Inicio rápido con Docker

La forma más corta de tener MIDAS funcionando (detalle en [Docker](#docker)):

```powershell
Copy-Item .env.docker.example .env.docker   # completa los valores; este archivo no se sube a Git
docker compose up -d --build                # levanta midas-web (puerto 3000) y midas-db
```

Abre `http://localhost:3000` y entra con tu usuario. Para crear el primero y para la instalación sin Docker, sigue [Instalación local desde cero](#instalación-local-desde-cero).

## Requisitos

- Windows 10/11.
- Node.js 18 o superior y npm.
- PostgreSQL y, opcionalmente, `psql` en el `PATH`. Como alternativa se puede usar pgAdmin.
- Visual Studio Code con la extensión Live Server, o cualquier servidor para archivos estáticos.

## Instalación local desde cero

### 1. Abrir la carpeta del proyecto

Abre la carpeta raíz `DashboardPostgres` en Visual Studio Code. Los comandos de esta guía se ejecutan desde esa carpeta, salvo que se indique lo contrario.

### 2. Crear la base de MIDAS

Crea una base local llamada `dashboard_db` y carga su esquema:

```powershell
psql -U postgres -c "CREATE DATABASE dashboard_db;"
psql -U postgres -d dashboard_db -f .\database\schema.sql
```

También puedes crear la base desde pgAdmin, abrir `database/schema.sql` en Query Tool y ejecutar el script sobre `dashboard_db`.

El backend crea o actualiza al arrancar algunas estructuras auxiliares de MIDAS, incluida la tabla de auditoría. Su preparación de esquema modifica las tablas propias de MIDAS indicadas en el código; no elimina restricciones de otras tablas de `public`.

### 3. Cargar una fuente para los proyectos

Con la sincronización de la API apagada, MIDAS lista los proyectos desde una base PostgreSQL. Elige **una** fuente:

- **Réplica local de PRISMA:** carga `database/export_bd_prisma_postgres.sql` en `dashboard_db`. El script reemplaza el esquema `prisma` existente: contiene `DROP SCHEMA prisma CASCADE`, por lo que **solo debe ejecutarse en una base local/de desarrollo donde se pueda reemplazar ese esquema**. No lo ejecutes sobre producción ni sobre una base que tenga información que debas conservar.
- **Datos sintéticos de demostración:** sigue [Elegir los datos de PRISMA](#elegir-los-datos-de-prisma) para crear el esquema aislado `prisma_demo`.
- **Base PostgreSQL de PRISMA:** solicita al responsable de PRISMA el host, base, esquema y una cuenta con permisos de solo lectura. Configura esos valores en las variables `PRISMA_DB_*` descritas más abajo. No uses credenciales de producción sin autorización.

La conexión a PRISMA se configura en modo de solo lectura. MIDAS no escribe sobre la base de PRISMA.

### 4. Configurar el backend

En `backend`, crea un archivo local llamado `.env` con este formato:

```env
DB_USER=postgres
DB_HOST=localhost
DB_NAME=dashboard_db
DB_PASSWORD=REEMPLAZA_CON_LA_CLAVE_LOCAL
DB_PORT=5432
JWT_SECRET=REEMPLAZA_CON_UN_SECRETO_ALEATORIO_LARGO
JWT_EXPIRES=4h
```

Opcionales (si no se indican, valen lo que dice cada comentario):

```env
PORT=3000                     # puerto del backend y del frontend
TIPOS_CAMBIO_AUTOMATICO=true  # false: no se leen de la API
TIPOS_CAMBIO_MANUAL=false     # true: un administrador también puede escribirlos a mano
TIPOS_CAMBIO_API_URL=https://open.er-api.com/v6/latest/USD
```

Genera un secreto JWT en una terminal de PowerShell:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Copia el resultado en `JWT_SECRET`. Debe tener al menos 32 caracteres. Para conectar a una base/esquema de PRISMA diferente del predeterminado, agrega las variables necesarias:

```env
PRISMA_DB_HOST=localhost
PRISMA_DB_PORT=5432
PRISMA_DB_NAME=nombre_de_base_prisma
PRISMA_DB_USER=usuario_solo_lectura
PRISMA_DB_PASSWORD=CLAVE_SUMINISTRADA_POR_EL_RESPONSABLE
PRISMA_DB_SCHEMA=public
```

Las variables `PRISMA_DB_*` no son obligatorias. Si no se indican, MIDAS utiliza la misma conexión de `DB_*` y busca el esquema `prisma`. Los valores `PRISMA_DB_*` que no se especifiquen usan el valor equivalente `DB_*`. `PRISMA_DB_SCHEMA` debe ser el esquema real donde estén las tablas requeridas.

En desarrollo, con el PRISMA local en Docker (`docker compose -f docker-compose.yml -f docker-compose.midas.yml up -d` en el repositorio de PRISMA), su PostgreSQL queda en `127.0.0.1:5433` con el esquema `public`. MIDAS abre esa conexión en modo solo lectura y la usa como respaldo: los cálculos usan lo leído de la API.

No compartas ni subas `backend/.env`, contraseñas ni tokens. No pegues secretos en capturas, tickets ni mensajes.

### 5. Instalar dependencias

Desde la carpeta raíz:

```powershell
Set-Location .\backend
npm install
```

### 6. Crear el primer usuario

El alta inicial se hace desde una **terminal interactiva** de VS Code. Abre otra terminal, entra a `backend` y ejecuta:

```powershell
Set-Location .\backend
npm run crear-usuario
```

El asistente solicita nombre, correo, rol y contraseña. La contraseña se escribe dos veces y aparece enmascarada; debe tener entre 8 y 72 caracteres. Para el primer usuario, elige el rol `1` (`admin_super`). La cuenta queda activa al terminar.

Roles disponibles:

1. `admin_super`: administración completa; siempre tiene todos los permisos y es el único que cambia los permisos de los roles.
2. `admin`: consulta y agrega variables, grupos Globales y borradores de métricas; puede previsualizar y enviar métricas.
3. `usuario`: consulta información y resultados.

Lo que pueden hacer `admin` y `usuario` se puede cambiar después en **Usuarios y permisos > Roles y permisos**.

Si el asistente informa que faltan tablas, revisa que `database/schema.sql` se ejecutó en `dashboard_db` y que `backend/.env` apunta a esa base.

> El registro desde la página web, si está habilitado para el entorno, crea una cuenta pendiente. Un `admin_super` debe activarla antes de que pueda iniciar sesión.

## Elegir los datos de PRISMA

### Usar datos sintéticos `[DEMO]`

Los datos de demostración son inventados. Sirven para probar proyectos, cálculos y comparación mensual; no son información real y no se deben presentar como resultados reales.

1. Instala las dependencias desde `backend` si aún no lo hiciste.
2. Desde `backend`, genera el SQL:

   ```powershell
   npm run generar-demo
   ```

3. Desde la raíz del proyecto, carga el archivo en la base local `dashboard_db`:

   ```powershell
   psql -U postgres -d dashboard_db -f .\database\prisma_demo_seed.sql
   ```

   También se puede ejecutar el archivo en pgAdmin. El script crea/actualiza solamente el esquema `prisma_demo`; no modifica `public` ni el esquema `prisma`.
4. En `backend/.env`, añade o cambia:

   ```env
   PRISMA_DB_SCHEMA=prisma_demo
   ```

5. Comprueba que las variables `DB_*` apunten a la base local con el esquema `prisma_demo`, y reinicia el backend.

El generador produce 12 proyectos de demostración y 144 registros mensuales de BENEFICIOS para el año actual. Los proyectos incluyen `[DEMO]` en su nombre y usan IDs reservados para que volver a cargar el SQL actualice esos registros en vez de acumular duplicados. Este conjunto no crea métricas ni grupos de MIDAS.

### Usar la réplica local de PRISMA

Si cargaste `database/export_bd_prisma_postgres.sql` en `dashboard_db`, deja `PRISMA_DB_SCHEMA` sin definir o indica:

```env
PRISMA_DB_SCHEMA=prisma
```

Recuerda que ese archivo reemplaza el esquema `prisma`; úsalo únicamente en una base local/de desarrollo.

### Usar una base de PRISMA autorizada

> La integración acordada con PRISMA es que MIDAS lea **solo por la API**, sin acceso a la base. Esta opción se conserva, pero no la uses con una base real de PRISMA sin acuerdo de su responsable.

Solicita al responsable de PRISMA los datos de conexión y un usuario de **solo lectura**. Configura las variables `PRISMA_DB_*` en `backend/.env`, indicando el esquema correcto, y reinicia el backend. Mantén `DB_*` apuntando a la base propia de MIDAS; no intercambies por accidente las conexiones.

## Iniciar y abrir MIDAS

### 1. Arrancar el backend

En una terminal:

```powershell
Set-Location .\backend
npm start
```

El backend escucha en `http://localhost:3000`. Deja la terminal abierta. Al inicio muestra el estado de la base de MIDAS, la sincronización, la API de PRISMA, los tipos de cambio, la API de informes, la copia local y cuál de las dos fuentes usa MIDAS. Si aparece `SIN CONEXIÓN`, revisa la configuración antes de usar la aplicación.

### 2. Abrir el frontend

El backend también entrega el frontend: abre `http://localhost:3000` (redirige a `/auth/login.html`) e inicia sesión con la cuenta creada en el paso anterior.

En desarrollo también sirve Live Server: abre `frontend/auth/login.html` con **Open with Live Server** (puerto 5500). `frontend/js/config.js` decide a qué backend llamar: el mismo origen cuando el backend entrega la página, o el puerto 3000 del mismo equipo con Live Server.

### 3. Cerrar

Cierra la pestaña del frontend y detén el backend con `Ctrl+C` en la terminal donde corre `npm start`.

## Cómo usar la aplicación

1. **Iniciar sesión:** introduce el correo y la contraseña de una cuenta activa.
2. **Resumen:** después de ingresar, MIDAS presenta los resultados de métricas activas. El **detalle global** consolida los grupos de todas las iniciativas; el **detalle por iniciativa** muestra cada iniciativa. El selector de moneda muestra cuánto vale un dólar en cada moneda. Esos valores se leen solos de la API al comenzar cada mes y quedan fijos todo el mes; desde el selector se abre la página **Tipos de cambio** (`resumen/tipos-cambio.html`), que muestra de dónde salió cada valor y cuándo se leyó.
3. **Panel de administración:** desde el Resumen abre el panel para gestionar variables, grupos y métricas según los permisos de tu rol.
4. **Usuarios y permisos:** desde el menú del perfil abre **Usuarios y permisos** (`admin/usuarios.html`). La pestaña **Cuentas** lista las cuentas; al elegir una se abre a la derecha su editor (datos, rol con lo que podrá hacer, contraseña y estado de la cuenta), sin ventanas emergentes. La pestaña **Roles y permisos** muestra una tabla con un permiso por fila y un rol por columna: marca o desmarca y pulsa **Guardar cambios**.
5. **Variables:** administra las variables personalizadas. Cada una muestra qué métricas activas la usan; para desactivarla, primero hay que desactivar esas métricas. Si una métrica enviada ya la usó, su valor no se edita. Las variables de PRISMA se ven al armar la ecuación.
6. **Grupos Globales:** crea o administra los grupos que organizan las métricas. Toda métrica nueva necesita un grupo.
7. **Crear una métrica:** selecciona un proyecto implementado, elige el nivel de detalle y el grupo, y escribe la ecuación con los recuadros de variables de PRISMA, variables personalizadas, métricas y operadores. Luego guarda el borrador. Puedes rectificar y previsualizar la métrica antes de enviarla.
8. **Enviar:** al enviar, el borrador pasa a activa y ya no se puede editar. Las métricas desactivadas aparecen en el historial y quien tenga el permiso de cambiar el estado de las métricas puede reactivarlas si cumplen las validaciones.
9. **Comparación mensual:** elige hasta qué mes consultar (nunca uno futuro), cuántos meses ver y el nivel de detalle. Cada mes se compara con el anterior. MIDAS no inventa un histórico si el origen no contiene períodos distintos.
10. **Perfil y cierre de sesión:** el perfil permite actualizar nombre, correo y contraseña. Para cambiar la contraseña se solicita la actual. Cierra sesión desde el menú de usuario.

## Roles y permisos

Lo que puede hacer cada rol se configura en **Usuarios y permisos > Roles y permisos**. Estos son los valores de fábrica (los que hay hasta que alguien los cambie; el botón **Volver a los valores de fábrica** los recupera):

| Módulo | Permiso | `admin_super` | `admin` | `usuario` |
|---|---|:---:|:---:|:---:|
| Consulta | Ver el Resumen, los detalles y los tipos de cambio (fijo) | Sí | Sí | Sí |
| Consulta | Entrar al panel de administración | Sí | Sí | No |
| Variables | Agregar variables personalizadas | Sí | Sí | No |
| Variables | Editar · Desactivar y reactivar · Eliminar | Sí | No | No |
| Métricas | Crear, editar, previsualizar y eliminar borradores | Sí | Sí | No |
| Métricas | Enviar métricas | Sí | Sí | No |
| Métricas | Desactivar y reactivar métricas activas | Sí | No | No |
| Grupos globales | Crear | Sí | Sí | No |
| Grupos globales | Editar · Eliminar | Sí | No | No |
| Tipos de cambio | Corregir a mano (solo con `TIPOS_CAMBIO_MANUAL=true`) | Sí | Sí | No |
| Usuarios | Ver, crear, editar, aprobar y desactivar cuentas | Sí | No | No |
| Usuarios | Eliminar cuentas y rechazar solicitudes | Sí | No | No |
| Roles | Cambiar los permisos de cada rol (solo Admin Super) | Sí | No | No |
| Actividad | Ver el registro de actividad y los logs | Sí | No | No |

- `admin_super` siempre tiene todos los permisos y no se le pueden quitar, para que nunca se pierda el control total.
- **Cambiar los permisos de cada rol** es exclusivo de `admin_super`. Quien no es `admin_super` tampoco puede dar ese rol ni cambiar, desactivar o eliminar una cuenta `admin_super`, aunque tenga permiso sobre las cuentas. Nadie puede cambiar su propio rol.
- Los permisos se guardan en `rol_permiso` y `rol_configurado` (el backend las crea al arrancar). Cada cambio queda en el registro de actividad con lo que se agregó (`+`) y quitó (`-`).
- Las sesiones abiertas reciben los permisos nuevos en menos de un minuto (la página se recarga sola).
- Todos pueden actualizar su perfil propio.

El backend revisa el permiso en cada ruta protegida. Cambiar u ocultar un botón en el navegador no concede ni revoca permisos.

## Ecuaciones de métricas

- Escribe nombres de variables o métricas tal como aparecen en MIDAS. Ejemplo: `Horas manuales * Valor hora`.
- Operadores disponibles: `+`, `-`, `*`, `/`, `%`, `^` y paréntesis. `%` calcula el residuo; los decimales pueden usar punto o coma.
- Se pueden usar variables disponibles para el proyecto y métricas activas del mismo proyecto.
- Una ecuación no puede llamarse a sí misma. No se puede desactivar una métrica activa si otra métrica activa depende de ella.
- La vista previa detecta errores, como nombres desconocidos, paréntesis incompletos o división por cero.

## Rutas de la API

La API local está en `http://localhost:3000`. Las rutas protegidas requieren una sesión iniciada; las operaciones administrativas exigen además el permiso indicado entre paréntesis (ver [Roles y permisos](#roles-y-permisos)).

| Método | Ruta | Uso |
|---|---|---|
| `POST` | `/login` | Iniciar sesión. |
| `POST` | `/registro` | Enviar una solicitud de cuenta pendiente. |
| `GET` | `/yo` | Obtener los datos actuales de la sesión y los permisos de su rol. |
| `PUT` | `/perfil` | Actualizar el perfil propio. |
| `GET` | `/paises` | Consultar países de PRISMA. |
| `GET` | `/proyectos` | Consultar proyectos Implementados. |
| `GET` | `/variables` | Listar variables. |
| `POST` | `/variables` | Crear variable (`variables.crear`). |
| `PUT`, `PATCH`, `DELETE` | `/variables/:id` y subrutas | Editar (`variables.editar`), cambiar estado (`variables.estado`) o eliminar (`variables.eliminar`). |
| `GET` | `/grupos-globales` | Listar grupos Globales. |
| `POST` | `/grupos-globales` | Crear grupo (`grupos.crear`). |
| `PUT`, `DELETE` | `/grupos-globales/:id` | Editar (`grupos.editar`) o eliminar grupo (`grupos.eliminar`). |
| `GET` | `/calculos` | Listar métricas visibles para el rol. |
| `POST` | `/calculos/previsualizar` | Calcular una ecuación sin guardarla (`metricas.borradores`). |
| `POST`, `PUT`, `DELETE` | `/calculos` y `/calculos/:id` | Crear, editar o eliminar borradores (`metricas.borradores`). |
| `POST` | `/calculos/:id/enviar` | Enviar un borrador y activarlo (`metricas.enviar`). |
| `PATCH` | `/calculos/:id/activar` o `/desactivar` | Cambiar estado (`metricas.estado`). |
| `GET` | `/dashboard/resumen` | Obtener el resumen de resultados. |
| `GET` | `/dashboard/evolucion-mensual?hasta=AAAA-MM&meses=N&capa=2\|3` | Evolución de cada grupo en los N meses (1 a 12) que terminan en `hasta`. |
| `GET` | `/tipos-cambio` | Tipos de cambio vigentes desde el dólar, con su origen (`api`, `manual` o `inicial`). |
| `GET` | `/tipos-cambio/historial?anio=AAAA` | Tipo de cambio guardado en cada mes del año. |
| `PUT` | `/tipos-cambio/:moneda` | Escribir una tasa a mano; solo con `TIPOS_CAMBIO_MANUAL=true` (`tipos_cambio.editar`). |
| `GET` | `/dashboard/ejecuciones?mes=AAAA-MM&iniciativa=&estatus=&pagina=` | Detalle por ejecución del Resumen (50 por página). |
| `GET` | `/api/informes` y subrutas | API de informes: ver [API de informes](#api-de-informes). |
| `GET` | `/api/capas` | Niveles de detalle disponibles. |
| `GET` | `/api/capas/global?moneda=COP` | Detalle global: total de cada grupo y aporte de cada iniciativa. |
| `GET` | `/api/capas/iniciativa?moneda=COP` | Detalle por iniciativa: cada iniciativa con sus grupos (nivel 2 y 3). |
| `GET` | `/api/capas/iniciativa/:proyectoId` | Detalle de una iniciativa. |
| `GET` | `/api/capas/anual?anio=2026&moneda=COP` | Detalle anual: por grupo, la suma de los meses cerrados del año (el ahorro se convierte con la tasa de cada mes). |
| `POST` | `/dashboard/ejemplos` | Crear dos borradores de demostración para un proyecto `[DEMO]`. |
| `GET` | `/historial` | Consultar métricas desactivadas. |
| `GET`, `POST`, `PUT`, `PATCH` | `/usuarios` y `/usuarios/:id` | Administrar cuentas (`usuarios.gestionar`). |
| `DELETE` | `/usuarios/:id` | Eliminar una cuenta o rechazar una solicitud (`usuarios.eliminar`). |
| `GET` | `/roles/permisos` | Roles, catálogo de permisos y lo que tiene cada rol (`usuarios.gestionar` o `roles.editar`). |
| `PUT` | `/roles/permisos` | Guardar los permisos de los roles (`roles.editar`). |
| `GET` | `/auditoria`, `/logs-sistema` | Consultar el registro de actividad y los logs (`actividad.ver`). |

## Tipos de cambio mensuales

El ahorro se calcula en dólares y se convierte a la moneda de cada país con el tipo de cambio **del mes**.

- **Cada mes:** MIDAS lee los valores de una API de tipos de cambio (por defecto [ExchangeRate-API](https://www.exchangerate-api.com/), `https://open.er-api.com/v6/latest/USD`, sin clave) y los guarda en `tipo_cambio_mes` como el valor de ese mes. Revisa cada hora: el día 1 guarda las tasas del mes nuevo y durante el mes no vuelve a leerlas (el valor del mes queda fijo; cada mes anterior se conserva en el historial).
- **Al reiniciar el servidor:** si faltan tasas del mes en curso o la última lectura tiene más de 24 h, las lee en ese momento. Si no, no vuelve a llamar a la API.
- **Si la API falla:** no se guarda nada, queda un aviso en los logs del sistema y se reintenta a la hora. Mientras tanto se usan las últimas tasas guardadas.
- **Sin ingreso manual:** los valores salen solo de la API; la página **Tipos de cambio** es de consulta y muestra de dónde salió cada valor. No hay que actualizarlos a mano: el servidor vuelve a leer las tasas del mes cada 24 h (y al reiniciar, si faltan o tienen más de 24 h). Al cerrar el mes queda guardada su última lectura.
- Para volver a permitir que un administrador las escriba a mano, define `TIPOS_CAMBIO_MANUAL=true` y reinicia. Una tasa escrita a mano queda como el valor del mes (`fuente = manual`) y la lectura automática de cada 24 h no la reemplaza.
- **Informes de meses pasados:** usan el tipo de cambio guardado en ese mes. Si ese mes no tiene uno, usan el del último mes anterior guardado y, si no hay ninguno, el vigente (`fuente_tasa` lo indica).
- Para usar otra API (por ejemplo, ExchangeRate-API con clave, o el valor oficial de un banco central), define `TIPOS_CAMBIO_API_URL`. Debe responder en JSON con base USD y las tasas en `rates` o `conversion_rates`. Para escribirlas solo a mano: `TIPOS_CAMBIO_AUTOMATICO=false`.

## API de informes

Todo lo necesario para que otro sistema (Power BI, Excel, un reporte) arme sus informes. Es de solo lectura y usa el mismo token de sesión que el resto de MIDAS: se obtiene con `POST /login` y se envía como `Authorization: Bearer <token>`.

| Ruta | Parámetros | Devuelve |
|---|---|---|
| `GET /api/informes` | — | Índice de informes disponibles. |
| `GET /api/informes/todo` | `moneda`, `desde=AAAA-MM` (opcional), `formato`, `tabla` (solo CSV) | Todo de una vez y sin escribir fechas: cada mes desde el primero con datos hasta el mes en curso, el total, cada iniciativa de cada mes y las ejecuciones que aún tienen detalle. En CSV, `tabla=iniciativas` (por defecto), `meses` o `ejecuciones`. |
| `GET /api/informes/mensual` | `mes=AAAA-MM`, `moneda`, `formato` | Totales del mes (ahorro, horas hombre, minutos, ejecuciones por estatus, tasa de éxito) y el detalle por iniciativa. |
| `GET /api/informes/anual` | `anio=AAAA`, `moneda`, `formato` | Totales de cada mes del año (hasta el mes en curso) y del año completo. |
| `GET /api/informes/iniciativas` | `mes=AAAA-MM`, `moneda`, `formato` | Cada iniciativa: ahorro mensual, ahorro generado en el mes, horas, minutos y ejecuciones. |
| `GET /api/informes/ejecuciones` | `mes=AAAA-MM`, `iniciativa`, `estatus`, `moneda`, `formato` | Cada ejecución del mes con su ahorro, ahorro por caso, horas y minutos. |
| `GET /api/informes/tipos-cambio` | `anio=AAAA`, `formato` | El tipo de cambio guardado en cada mes. |

- **Sin cambiar fechas:** sin `mes` o `anio`, cada ruta usa el mes o el año en curso, y `/todo` llega siempre hasta el mes en curso: al pasar el mes, la misma dirección ya trae el mes nuevo.
- **Moneda:** los montos se entregan en dólares; `?moneda=COP` los convierte con el tipo de cambio de ese mes. Las horas y los minutos no se convierten.
- **Formato:** JSON por defecto; `?formato=csv` descarga un archivo CSV (UTF-8, separado por comas, decimales con punto) que Excel y Power BI abren directo.
- **Ahorro:** `ahorro` es lo que cada iniciativa generó en el mes según sus métricas (valor mensual × días en operación del mes), igual que el Detalle global. `ahorro_ejecuciones` es la suma del cálculo de sus ejecuciones exitosas, el mismo del Detalle por ejecución: (casos × tiempo de 1 caso a mano − duración de la ejecución) × `costo_hora_hombre_usd`. Los dos coinciden cuando la métrica de ahorro es `api_horas_ahorradas * costo_hora_hombre_usd`.
- **Meses cerrados:** al cerrar un mes, MIDAS guarda su resultado por iniciativa y borra el detalle de cada ejecución, así que `/ejecuciones` de un mes cerrado puede venir vacío; sus totales siguen en `/mensual` y `/anual`.

El navegador usa una cookie de sesión; un cliente que no es navegador envía `"cliente":"api"` al iniciar sesión y recibe el token en el cuerpo para mandarlo en `Authorization: Bearer`.

Ejemplo en PowerShell:

```powershell
$login = Invoke-RestMethod -Method Post -Uri http://localhost:3000/login -ContentType "application/json" -Body '{"email":"usuario@sonda.com","password":"...","cliente":"api"}'
Invoke-WebRequest -Uri "http://localhost:3000/api/informes/anual?anio=2026&moneda=CLP&formato=csv" -Headers @{ Authorization = "Bearer " + $login.token } -OutFile informe-2026.csv
```

## Subir MIDAS a un servidor

1. Instala Node.js 18 o superior y PostgreSQL (o usa un PostgreSQL administrado).
2. Clona el repositorio y crea la base: `psql -U postgres -d dashboard_db -f database/schema.sql`. Al arrancar, el backend completa por su cuenta las tablas que falten (incluida `tipo_cambio_mes`).
3. En `backend`, copia `.env_example` a `.env` y completa los valores del servidor (base, `JWT_SECRET` nuevo, URL y token LECTOR de PRISMA, `PRISMA_SYNC_HABILITADA=true`). El `.env` nunca se sube al repositorio.
4. `npm ci --omit=dev` y `npm start` (o como servicio, por ejemplo con PM2 o un servicio de Windows).
5. Abre `http://SERVIDOR:3000`: el mismo backend entrega el frontend y la API, así que no se necesita Live Server ni cambiar direcciones en el código.
6. El servidor necesita salida a internet hacia la API de tipos de cambio (`open.er-api.com` o la que se configure) y hacia la API de PRISMA.
7. Crea el primer usuario con `npm run crear-usuario`.
8. Para exponerlo fuera de la red interna, ponlo detrás de HTTPS (proxy inverso) y revisa CORS y los controles de acceso (ver [Seguridad y datos](#seguridad-y-datos)).

## Power BI, API de PRISMA y Docker

### Power BI

Power BI no está integrado ni configurado en esta versión de MIDAS. Power BI Desktop puede usarse localmente para desarrollar o probar un informe. Para una publicación o actualización desde Power BI Service con una fuente local, falta que la organización defina:

- qué servidor Windows corporativo puede alojar el gateway;
- quién administra ese servidor y habilita la conectividad;
- qué cuenta y licencia de Power BI se asignarán y qué modalidad de publicación/compartición se necesita.

El gateway es el puente entre Power BI Service y una fuente de datos local; no es una licencia. MIDAS no instala ni configura el gateway, ni administra licencias.

### API de PRISMA

MIDAS lee por completo cada 24 horas, y antes si detecta una iniciativa nueva, la API de PRISMA (`/api/v1`, solo `GET`) y guarda los datos en sus tablas `prisma_*`. Está **apagada por defecto**. Para habilitarla, agrega en `backend/.env` y reinicia el backend:

```env
PRISMA_API_BASE_URL=https://SERVIDOR_DE_PRISMA
PRISMA_API_TOKEN=TOKEN_LECTOR
PRISMA_SYNC_HABILITADA=true
```

- La URL sirve con o sin `/api/v1` al final. Si falta la URL o el token, el error queda en los logs del sistema y MIDAS sigue funcionando.
- Entre lecturas, cada 10 minutos MIDAS consulta solo el inventario (`/iniciativas`). Si aparece una iniciativa nueva, o una que reingresó, hace enseguida la lectura completa, y las 24 horas se cuentan desde ella. Si no hay ninguna, no escribe nada. Las salidas y los demás cambios se recogen en la lectura completa.
- La última ejecución queda en `prisma_sincronizacion` y en los logs del sistema. Tras un error se reintenta a la hora.
- Las ejecuciones se leen por días cerrados (hora de Santiago). Cada par código y día se guarda una sola vez (`prisma_ejecucion_lote`), porque PRISMA no entrega un identificador por ejecución.
- Nada se borra: una iniciativa que deja de verse se marca en `fuera_de_alcance_en`.
- Los proyectos, los países, las variables `api_*`, las horas mensuales (HH reales medidas) y la comparación mensual salen solo de estas tablas. La copia en `PRISMA_DB_*` no reemplaza a la API: con la sincronización habilitada solo sirve para que los proyectos ya conocidos conserven su id (se enlazan por código de iniciativa). Un dato faltante aparece sin valor y con su motivo, nunca como cero.
- PRISMA solo entrega iniciativas `Implementado` **con datos reales confirmados**: la lista puede ser menor que el total de implementadas de PRISMA.
- El detalle se vuelve a pedir cuando cambia `ultima_modificacion` y, por seguridad, cada 7 días.
- Cada lectura guarda el ambiente (`PRISMA_API_BASE_URL`). Al cambiarlo, se vuelve a leer sin esperar 24 h y los resultados anteriores no se atribuyen al nuevo. Cada instancia necesita su propio token LECTOR.
- `/entradas` se consulta desde la última entrada conocida menos 5 minutos, descartando por código lo ya procesado.
- `mediciones` se consulta con `desde`/`hasta` y `ejecuciones` con `dia`. PRISMA conserva las ejecuciones solo del mes actual y el anterior: si MIDAS pasa demasiado tiempo sin sincronizar, los días depurados no se recuperan.

#### Cambio de ambiente

- Una dirección local (`127.0.0.1`) solo sirve en el mismo equipo, no para un servidor MIDAS remoto.
- Si la API devuelve 0 iniciativas, revisa con el responsable de PRISMA que cumplan sus reglas de visibilidad. MIDAS no modifica PRISMA.
- Cada instancia requiere URL HTTPS, API habilitada y un token LECTOR creado en ella.

Antes de pasar a una instancia nueva:

1. Guarda su URL y su token en un archivo **fuera del repositorio**, accesible solo para tu usuario. No edites `backend/.env` todavía.
2. Prueba solo con `GET`, en un proceso aparte, sin sincronizar y sin mostrar el token.
3. Si el certificado es interno, pide la CA corporativa en formato PEM y define `NODE_EXTRA_CA_CERTS` en la terminal **antes** de iniciar Node (ponerla en `backend/.env` no tiene efecto). Nunca desactives la verificación TLS.
4. Con los resultados revisados y aprobados, cambia `backend/.env` y reinicia. Con la sincronización habilitada, el reinicio lee la instancia nueva de inmediato.

### Pruebas

Pruebas: `npm test` desde `backend`. Las de sincronización necesitan una base PostgreSQL **desechable** (las pruebas la vacían) cuyo nombre termine en `_prueba`, indicada en `MIDAS_TEST_DB_URL`; sin ella se omiten.

### Docker

MIDAS incluye `Dockerfile`, `docker-compose.yml` y `.dockerignore`. Levanta dos contenedores: `midas-web` (backend y frontend, puerto 3000) y `midas-db` (PostgreSQL de MIDAS), conectados a la red del PRISMA local.

1. Copia `.env.docker.example` a `.env.docker` y completa los valores (nunca se sube a Git). La contraseña de la base se escribe en `DB_PASSWORD` y `POSTGRES_PASSWORD` (la misma).
2. Si PRISMA corre en Docker en el mismo equipo, levántalo primero y añade `docker-compose.prisma-local.yml` (ver el README); si está en otro servidor, solo pon su URL en `PRISMA_API_BASE_URL`.
3. `docker compose up -d --build`. La imagen **copia** `backend/` y `frontend/`: tras cada cambio hay que reconstruir con `docker compose up -d --build midas-web`.
4. No ejecutes `npm start` a la vez: usan el mismo puerto 3000.

Los logs de auditoría y del sistema se copian a `logs/`. No incluyas contraseñas ni secretos en imágenes, archivos versionados o logs.

## Seguridad y datos

- `backend/.env` contiene credenciales y secretos locales; no se comparte ni se sube.
- **Bloqueo del inicio de sesión (por IP):** los 4 primeros fallos no bloquean; del 5.º al 9.º cada fallo bloquea 1, 2, 3, 4 y 5 minutos, y con el 10.º la IP queda bloqueada **1 hora** y se empieza de cero. El servidor responde 429 con el tiempo que falta y la pantalla de login muestra una cuenta regresiva. Un acierto borra los fallos; una hora sin fallar también. Los contadores están en memoria: reiniciar el servidor los reinicia.
- **Sesión en cookie HttpOnly:** el token JWT viaja en la cookie `midas_sesion` (`HttpOnly; SameSite=Strict`, y `Secure` cuando la conexión es HTTPS). El JavaScript de la página no puede leerla, así que un XSS no se lleva la sesión; no se guarda nada en `localStorage` ni en `sessionStorage` (solo los datos del usuario, sin secretos). La sesión dura **4 horas** (el token y la cookie vencen juntos; `JWT_EXPIRES` solo la cambia si hace falta). Cerrar sesión llama a `POST /logout`, que borra la cookie.
  - En el servidor con HTTPS: `COOKIE_SECURE=true`, o `TRUST_PROXY=1` si hay un proxy inverso que termina el HTTPS.
  - Con la página en otro origen (Live Server), `CORS_ORIGENES` lista los orígenes que pueden usar la cookie (por defecto `http://localhost:5500` y `http://127.0.0.1:5500`).
  - Las peticiones que cambian datos y llegan con cookie deben venir del propio sitio (se revisa `Origin`), además de `SameSite=Strict`.
- Las contraseñas de usuarios se almacenan como hashes; el secreto JWT debe ser largo, único y privado.
- Usa para PRISMA una cuenta autorizada de solo lectura. No conectes una base de producción durante pruebas sin autorización y respaldo.
- `database/export_bd_prisma_postgres.sql` elimina y recrea el esquema `prisma`: ejecútalo solo sobre una base local preparada para ello.
- Los datos `[DEMO]` son sintéticos; no representan cifras de proyectos reales.
- Las pruebas automatizadas se ejecutan con `npm test` desde `backend` (ver [Pruebas](#pruebas)).
- `.gitignore` excluye `.env` y sus variantes, certificados y claves, bases, respaldos, logs, `.vscode/` y `docs/architecture/`. Ignorar un archivo no retira lo que ya esté en el historial de Git.
- La conexión del frontend usa HTTP local para desarrollo. Antes de exponer la aplicación fuera de un entorno local se deben definir HTTPS, CORS, gestión segura de secretos y controles de acceso acordes al entorno corporativo.

## Solución de problemas

### El backend no inicia por variables faltantes

Comprueba que `backend/.env` exista y tenga `DB_USER`, `DB_HOST`, `DB_NAME`, `DB_PASSWORD`, `DB_PORT`, `JWT_SECRET` y `JWT_EXPIRES`. `JWT_SECRET` debe tener al menos 32 caracteres.

### No conecta a PostgreSQL

Confirma que PostgreSQL esté iniciado, que host/puerto/base/usuario/contraseña sean correctos y que `database/schema.sql` se haya ejecutado en `dashboard_db`. Revisa el mensaje de conexión en la terminal del backend.

### No aparecen proyectos

Confirma cuál fuente seleccionaste. Para la réplica, debe existir `prisma.iniciativas`; para datos sintéticos, configura `PRISMA_DB_SCHEMA=prisma_demo` y carga `database/prisma_demo_seed.sql`. Si usas la base corporativa, verifica el esquema y los permisos con su responsable.

### No abre el inicio de sesión o falla la conexión desde el navegador

Confirma que el backend siga activo en `http://localhost:3000`, que Live Server esté sirviendo la carpeta `frontend` y que el navegador no muestre un error de conexión. El frontend debe apuntar al mismo host y puerto donde escucha el backend.

### No puedo crear al usuario desde `npm run crear-usuario`

Ejecuta el comando desde una terminal interactiva, después de configurar `backend/.env`, instalar dependencias y crear el esquema de MIDAS. No funciona en una sesión que no permita entrada interactiva para la contraseña.

## Estructura del proyecto

```text
DashboardPostgres/
├── backend/
│   ├── app.js
│   ├── prismaApi.js          # cliente GET de la API de PRISMA
│   ├── prismaSync.js         # sincronización cada 24 h
│   ├── prismaProyectos.js    # proyectos y fuente de datos
│   ├── prismaVariables.js    # variables api_*
│   ├── ecuaciones.js
│   ├── capas.js              # niveles de detalle (anual, global y por iniciativa)
│   ├── detalleAnual.js       # detalle anual: cierre mensual por grupo
│   ├── archivoLogs.js        # copia de los logs a archivos
│   ├── tiposCambio.js        # tipo de cambio de cada mes, automático
│   ├── permisos.js           # catálogo de permisos y permisos de cada rol
│   ├── informes.js           # API de informes (JSON y CSV)
│   ├── limpiarDemo.js        # con --confirmar borra datos; revisar antes
│   ├── crearAdmin.js
│   ├── generarDatosDemo.js
│   ├── test/
│   ├── package.json
│   └── .env                  # local, no compartir
├── docs/
│   └── architecture/         # diagrama MIDAS-PRISMA; local, no se sube
├── database/
│   ├── schema.sql
│   ├── export_bd_prisma_postgres.sql
│   └── prisma_demo_seed.sql
├── frontend/
│   ├── admin/
│   │   ├── actividad.html
│   │   ├── metricas.html
│   │   ├── panel.html
│   │   └── usuarios.html     # cuentas y roles y permisos
│   ├── auth/
│   │   ├── login.html
│   │   └── registro.html
│   ├── assets/
│   ├── css/
│   ├── js/
│   └── resumen/
│       └── inicio.html
├── scripts/
│   └── check-mojibake.js
├── Dockerfile
├── docker-compose.yml
├── .env.docker.example       # plantilla; el .env.docker real no se sube
├── README.md
└── docs/referencia.md        # este documento
```

### Comandos disponibles

Ejecuta estos comandos desde `backend`:

| Comando | Descripción |
|---|---|
| `npm install` | Instala dependencias del backend. |
| `npm start` | Inicia la API y el frontend en el puerto 3000 (o en `PORT`). |
| `npm test` | Ejecuta las pruebas automatizadas. |
| `npm run crear-usuario` | Abre el asistente interactivo para crear un usuario activo. |
| `npm run generar-demo` | Genera el SQL de datos sintéticos en `database/prisma_demo_seed.sql`. |
