# Peters Wheels — Nube Supabase (Fase 2 + offline-first)

La aplicación sigue siendo **local-first**: sin internet funciona con `localStorage` y el kardex de `pw-engine.js`. Cuando hay sesión de Supabase:

- cada evento de inventario local se envía a `inventory_events` (idempotente por `event_id`);
- cada venta/gasto/apartado/corte nuevo o modificado se envía a `documents`;
- el servidor mantiene `inventory_balances` por sucursal + tipo + código;
- cada dispositivo baja solo lo nuevo (`server_seq > cursor`) y aplica eventos con el mismo motor idempotente;
- la matriz recibe ventas y movimientos de las sucursales sin archivos JSON manuales.

## 1. Aplicar la migración

1. Abre Supabase → **SQL Editor → New query**.
2. Copia todo el contenido de [`migrations/20261216000001_pw_core.sql`](migrations/20261216000001_pw_core.sql).
3. Pulsa **Run**. Debe terminar en *Success*.

La migración crea tablas, RLS, triggers y RPC. Es idempotente para una instalación nueva; si ya la ejecutaste antes de agregar `pw_set_balances`, vuelve a ejecutar el archivo completo (usa `create or replace` y `if not exists`).

Comprueba en **Table Editor** que existen: `branches`, `profiles`, `products`, `inventory_balances`, `inventory_events`, `documents`.

## 2. Crear usuarios (Auth)

En Supabase → **Authentication → Users → Add user → Create new user**:

- Correo real y contraseña segura.
- Activa **Auto Confirm User** (el proyecto tiene la confirmación por correo activada).
- Alternativa para el piloto: Authentication → Sign In / Providers → Email → desactivar *Confirm email*.

El trigger `on_auth_user_created_pw` crea automáticamente un perfil `usuario` sin sucursal. La contraseña nunca se guarda en la app ni en este repositorio.

### Promover al administrador de la matriz

En SQL Editor, sustituye el correo:

```sql
update public.profiles
   set role = 'admin', full_name = 'Administrador Matriz'
 where email = 'admin@tuempresa.com';
```

### Asignar una sucursal a un usuario de tienda

Los `id` de sucursal son los mismos que usa la app local (`s1`, `s2`, los que tenga la matriz). Después de sembrar la nube desde la matriz:

```sql
select id, name from public.branches order by id;

update public.profiles
   set role = 'usuario', branch_id = 's2', full_name = 'Encargado Norte'
 where email = 'norte@tuempresa.com';
```

Un usuario con `branch_id` solo puede leer y sincronizar su propia sucursal (RLS + validaciones dentro de las RPC). Un usuario `admin` puede ver y sincronizar todas.

## 3. Primera siembra: SOLO desde la matriz

La matriz debe tener su inventario actual y cuadrado. En la app:

1. Inicia sesión local como administrador (PIN de la app local).
2. Ve a **Configuración → Datos → ☁️ Nube y sincronización**.
3. Escribe el correo/contraseña del administrador de Supabase y pulsa **Iniciar sesión**.
4. Pulsa **Sembrar nube desde esta matriz**. Antes descarga automáticamente un respaldo JSON local.
5. Se publican: sucursales, catálogo de productos, **todos** los eventos del kardex, ventas/gastos/apartados/cortes, y se fijan los saldos absolutos de `inventory_balances` iguales al inventario actual de la matriz.

> ⚠️ Sembrar fija saldos absolutos. Hazlo una sola vez desde la matriz, no desde una tienda y no desde dos dispositivos. Si más adelante se necesita corregir saldos, debe hacerse con eventos/ajustes, no re-sembrando a ciegas.

### ¿La tienda ya tenía datos locales antes de la nube?

Primero debe enviar su corte JSON a la matriz como hasta ahora; la matriz lo importa y **después** siembra la nube. La tienda entra con su usuario de Supabase en un dispositivo limpio (o acepta reemplazar su copia local): la app descarga el snapshot central de su sucursal y desde ese momento sincroniza incrementalmente. La app avisa y no reemplaza nada sin confirmación.

## 4. Dispositivos de sucursal

En cada tienda, abre la app actualizada y en la pantalla de acceso pulsa **☁️ Iniciar sesión en la nube (Supabase)**. Ingresa con el correo/contraseña del usuario de esa sucursal.

- Si el dispositivo es nuevo (sin inventario/ventas locales), descarga automáticamente el estado central de su sucursal.
- Si ya tiene datos locales, pide confirmación antes de reemplazarlos; se recomienda respaldo previo.
- Después inicia sesión la app con rol de sucursal y sin acceso a Configuración.

### Operación diaria

- Sin internet: todo funciona local. Los eventos/documentos quedan pendientes (`_syncAt` vacío).
- Con internet: sincronización automática cada 30 s, al recuperar conexión (`online`), al enfocar y con el botón superior **☁️ …** o **Sincronizar ahora**.
- El botón superior muestra: `Al día`, `Sincronizando…`, `Sin internet`, `Error de sync`, `Pendiente` o `Configurar nube`.
- Si el navegador se recarga sin internet, el acceso de nube muestra **Entrar sin conexión como …** usando el perfil cacheado.
- El respaldo JSON local y el paquete de sucursal siguen disponibles como respaldo manual.

## 5. Seguridad y alcance

- La `sb_publishable_…` / anon key es pública por diseño. Está en `pw-config.js`. **Nunca** pongas ahí la `service_role` ni la contraseña de la base.
- Toda escritura pasa por funciones `SECURITY DEFINER` con `search_path` fijo; las tablas solo tienen `SELECT` para `authenticated` y RLS por rol/sucursal. No hay INSERT/UPDATE directo del cliente.
- `inventory_events` es inmutable: un `event_id` repetido se ignora; el saldo se actualiza en la misma transacción.
- Los documentos usan *last-write-wins* por `uid` (con `server_seq` nuevo en cada cambio). Los eventos de inventario son aditivos e idempotentes; si dos dispositivos editan el mismo documento simultáneamente, gana el último push. Para el piloto se recomienda **un dispositivo por sucursal**.
- Cambios de catálogo (nombres, costos/precios) los publica la matriz en su siguiente sincronización. Las tiendas actualizan su catálogo al descargar de nuevo el estado central (`Descargar estado de la nube` está disponible para admin; en tienda se refresca al vincular un dispositivo nuevo).
- Los usuarios/PIN locales siguen siendo un acceso de UI para el modo local; la seguridad real de la nube es la sesión Supabase. Se recomienda que cada dispositivo use solo el acceso de nube cuando esté conectado.
- No se sincronizan `usuarios`/PIN locales, `servicios`, `vendedores`, `proveedores` ni `metodosPago`: permanecen como configuración local por dispositivo. Los documentos sincronizados conservan el nombre del vendedor/método en su payload para reportes.

## 6. Pruebas

`tests/fake-supabase.js` es un Supabase en memoria que aplica RLS y las RPC igual que la migración. Las pruebas cubren:

- `tests/sql.test.js` ejecuta la migración real en PostgreSQL WASM (PGlite): trigger de perfiles, catálogo, saldos, idempotencia, transaccionalidad, RLS y permisos;
- `scripts/simular-red.js` / `tests/simulation.test.js`: jornada completa de 1 matriz + 4 tiendas (2 offline), con compras, traspasos, cancelación y apartado; el informe generado está en `docs/simulacion-4-sucursales.md`;
- login, refresh de token y logout;
- siembra de la matriz con eventos propios e importados;
- descarga snapshot de una sucursal;
- venta offline → outbox → servidor → matriz;
- cancelación propagada y sin duplicar documentos/eventos;
- RLS: una sucursal no puede escribir en otra ni sembrar saldos/catálogo;
- UI real en jsdom: formulario de acceso de nube, siembra, vinculación de tienda, venta offline y sincronización.

```bash
npm install
npm test
```

## 7. Respaldo / recuperación

- Respaldo completo local: sigue siendo el JSON de Configuración → Datos.
- Respaldo central: Supabase (Backups del proyecto / export SQL).
- Si un dispositivo se pierde: iniciar sesión con su usuario de sucursal en un dispositivo nuevo; descarga el estado de su sucursal.
- Si se publica un error de código: la rama de trabajo es `fix/kardex-cronologico`; no fusionar a `Nomadas-tours` hasta completar el pilotaje.
