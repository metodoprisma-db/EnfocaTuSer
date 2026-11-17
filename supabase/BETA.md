# Base de datos para beta externa

Preparado el 17/11/2026. No aplicado a servicios externos.

1. Guardar una copia de seguridad y comprobar su restauración en un entorno aislado.
2. Ejecutar `beta-preflight.sql` en staging, comparar políticas, grants, funciones,
   constraints y versiones con la configuración real. La consulta solo devuelve
   estructura y recuentos de anomalías, sin diarios ni perfiles.
3. Resolver mediante revisión cualquier diferencia desconocida. No ejecutar
   `schema.sql` sobre una instalación existente para reconciliarla.
4. Revisar y aplicar en staging, en orden:
   `migrations/20261117125441_beta_operations.sql` y
   `migrations/20261117125444_beta_admin.sql`.
5. Probar con dos cuentas verificadas de staging y administración con MFA. Repetir
   la matriz de permisos sobre PostgREST y Auth reales, además de las pruebas
   locales de PostgreSQL con PGlite. PGlite usa un esquema Auth sintético, no prueba
   SMTP, configuración de CAPTCHA, URLs, cookies ni eliminación real de GoTrue.
6. Revisar SQL y evidencia antes de autorizar su aplicación productiva. Publicar
   el frontend compatible con operaciones después del cambio de permisos.

Los scripts son migraciones de una sola aplicación, no scripts repetibles.
`schema.sql` queda como baseline histórico para instalaciones aisladas de prueba.
Una instalación nueva necesita ese baseline y luego ambas migraciones.

## Contrato y conservación

`beta_apply_operations(p_operations jsonb, p_epoch bigint, p_owner_id uuid)` recibe hasta 100
operaciones por lote y 1 MiB de JSON. Cada operación lleva `id` UUID, `type` y
`record`. `putAssessment` y `profile` también llevan `expectedRevision`.
La respuesta contiene `epoch`, `revision`, `applied` y `conflicts`.
`beta_sync_status(p_owner_id uuid)` devuelve la época y revisión de esa identidad.
`p_owner_id` debe ser la identidad capturada al crear el trabajo, y se compara
con `auth.uid()` antes de mutar. Así, un cambio de token A a B durante una petición
no puede subir la cola de A a B. No se debe sustituir por la identidad más reciente.

Los recibos guardan UUID y SHA-256 del pedido, sin contenido personal. Repetir el
mismo pedido no repite la mutación. Reutilizar un UUID con otro pedido devuelve
`operation_id_reused`. Los borrados tienen tombstones persistentes. Un registro
atrasado nunca se reintroduce por ausencia en una lectura parcial.

`clearContent` y `resetProgress` se envían solos y cambian la época. Repetir un
reset confirmado devuelve su recibo y no elimina datos nuevos. Operaciones de un
dispositivo desconectado con otra época devuelven `epoch_mismatch`; el cliente
debe conservarlas para recuperación explícita y no reenviarlas con la nueva
época automáticamente. `resetProgress` conserva diario, pausas y fotografías.
`clearContent` borra las cuatro tablas personales y preferencias personales del
perfil. Conserva correo Auth, cuenta, rol, pases y metadatos comerciales.

`deleteJournal` borra también una pausa vinculada y todas sus notas asociadas de
la misma propietaria, para no conservar el escrito original en otra tabla.
Los conflictos `revision_conflict` y `record_conflict` no se confirman como
guardados; el cliente conserva su operación y ofrece recuperación. La revisión
es global por cuenta y conservadora: una modificación independiente puede causar
un conflicto recuperable. No se resuelve por el reloj del dispositivo.

Las entradas de progreso no se sobrescriben. Una práctica extra desmarcada puede
volver a completarse con `record.restore=true` y `expectedRevision` actual;
un dispositivo atrasado no puede retirar el tombstone sin detectar conflicto.

`delete_my_account('ELIMINAR MI CUENTA', p_owner_id)` vincula la confirmación a la
identidad capturada, exige sesión vigente, revoca sus sesiones
y elimina Auth y datos dependientes mediante cascada. No promete borrar backups
de proveedores o copias de otros dispositivos al instante. Impide eliminar la
última cuenta administradora. Probar su compatibilidad con la versión real del
esquema Auth en staging antes de habilitar el botón productivo.

## Permisos y límites

Las tablas personales admiten SELECT de la propietaria con sesión Auth vigente y
correo confirmado. Se revocan escrituras directas, incluso grants por columna de
`profiles`. Todas las mutaciones pasan por RPC que comprueba pertenencia, sesión,
límites y claves de idempotencia. No depende del firewall de Vercel.

Límites iniciales de beta, ajustables por operador en `beta_private.limits`:

| Límite | Valor |
| --- | --- |
| Notas por cuenta | 5000 |
| Pausas por cuenta | 5000 |
| Operaciones aceptadas por cuenta y día del servidor | 1000 |
| Recibos por cuenta | 100000 |
| Título de diario | 200 caracteres |
| Contenido o reflexión | 20000 caracteres |
| Situación y nota de pausa, cada una | 20000 caracteres |
| Emoción y lugar corporal | 200 caracteres |
| Pensamientos de pausa | 50 elementos y 20000 bytes serializados |

El frontend puede usar límites más pequeños. Revisar volúmenes existentes con
el preflight: los constraints de tamaño y de FK se agregan `NOT VALID` para
preservar filas anteriores. No se truncan ni borran. Revisar anomalías con su
propietaria antes de validar constraints históricos. La FK nueva impide vincular
una práctica ajena en nuevas escrituras, aunque existan filas anteriores.

Antes de abrir registro público, configurar y probar en Supabase confirmación
de correo, SMTP, CAPTCHA de Auth, límites de registro/login/recuperación y
contraseñas filtradas según capacidades del plan. El widget del frontend no
habilita por sí solo ninguna protección en el endpoint real de Auth.

Nuevos perfiles reciben `free_beta`/`active`. Los perfiles y vínculos comerciales
anteriores permanecen. Se revoca `claim_billing_email` y el trigger de alta deja
de rechazar registros por correos de compra declarados sin verificación. Esta
beta no concede derechos por un correo libre ni implementa cobros.

## Administración

Las lecturas administrativas verifican sesión y rol en servidor. Las mutaciones
de acceso usan `beta_admin_update_user_access` con parámetros anteriores más
`p_request_id uuid` y `p_actor_id uuid`; vinculan al actor capturado, exigen `aal2`,
revisan de nuevo el rol bajo bloqueo y guardan
una auditoría de cambios de acceso, sin contenido de diarios. El pedido debe
conservar su UUID al reintentar. Puede promover y despromover, preservando una
administradora. Las escrituras de anuncios también exigen MFA mediante políticas
restrictivas. Enrolar y probar MFA antes de usar el panel actualizado.
`beta_admin_list_users(p_search, p_limit, p_before_created_at, p_before_id)` pagina
por `created_at DESC, id DESC`, con hasta 100 filas. La función anterior sin
paginación queda sin permiso de ejecución para clientes.

## Reversión compatible

Si falla una migración durante su transacción, PostgreSQL revierte ese archivo.
Si ya se confirmó y hay un incidente, detener escrituras y publicar una versión
de solo lectura compatible, conservando esquema, recibos, épocas y tombstones.
Se prepararon `beta-emergency-readonly.sql` y `beta-resume-writes.sql` para
revisión y ejecución manual. La suite aislada comprueba que bloquean las RPC
sensibles, mantienen lecturas y nunca restauran UPDATE directo de perfiles.
Suspender nuevas altas de Auth por separado si el incidente lo requiere.
No volver al frontend antiguo con escrituras directas ni restaurar sus grants:
eso reabriría la reaparición de borrados y el bypass de cuotas.

Corregir hacia adelante con una migración revisada. Una restauración de backup
requiere reconciliar borrados y recibos posteriores antes de permitir escrituras.
RPO, RTO y conservación de backups requieren decisión operativa y prueba real.
