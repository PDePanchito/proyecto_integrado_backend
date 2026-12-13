# MVP-V1 · Datos ficticios y casos de prueba

Responsable: Moisés Castillo. Revisión: Francisco. Tarea: [MVP-V1 (backend #19)](https://github.com/PDePanchito/proyecto_integrado_backend/issues/19).

**Estado: ronda V2 del 11-12-2026 en local, completada con evidencia del 12 y 13-12-2026.** De 60 casos, 59 aprobados, 1 bloqueado y ninguno sin ejecutar ni fallido. El [registro de ejecución](#registro-de-ejecución) resume los entornos y lo que falta. Este documento define los datos y los pasos para probar el MVP, y guarda los resultados de [MVP-V2 (backend #20)](https://github.com/PDePanchito/proyecto_integrado_backend/issues/20).

Los datos están en [`test/fixtures/mvp-v1-dataset.json`](../test/fixtures/mvp-v1-dataset.json). Ese archivo es la fuente única: las tablas de este documento lo resumen. `yarn test` comprueba que los datos sean consistentes (referencias, RUT, roles, saldos esperados) y que cada caso tenga todos sus campos.

## Reglas de uso

- Todos los datos son inventados. No reemplazarlos por clientes, trabajadores ni documentos reales.
- Cargar estos datos solo en una base local o de prueba, nunca en la base de producción.
- El repositorio no guarda contraseñas. Quien carga los datos define una frase de prueba de 15 caracteres o más (mínimo del [contrato de sesión](login-session-contract.md)) y la comparte con el equipo fuera de GitHub. No escribirla en issues, PR ni capturas.
- Para las fotos de prueba usar objetos neutros. No fotografiar personas, patentes, documentos ni instalaciones reales de clientes.
- Recargar los datos antes de cada ronda de pruebas. CP-03, CP-04 y CP-07 bloquean o desactivan cuentas, y los casos de inventario cambian el stock.

## Datos ficticios

### Cuentas

Una cuenta activa por cada uno de los seis roles, dos técnicos y dos supervisores con obras distintas para probar el acceso ajeno, una segunda cuenta de Gerencia y dos cuentas para pruebas de desactivación.

| Usuario | Nombre visible | Rol | Activa | Uso en las pruebas |
| --- | --- | --- | --- | --- |
| `gerencia.demo` | Gerente Demo | `management` | Sí | Autoriza reversas, consulta todo y administra accesos. |
| `gerencia2.demo` | Gerenta Suplente Demo | `management` | Sí | Regla de la última cuenta activa de Gerencia. |
| `finanzas.demo` | Analista Finanzas Demo | `finance` | Sí | Clientes, proveedores, cobros y pagos. |
| `bodega.demo` | Encargado Bodega Demo | `warehouse` | Sí | Movimientos de inventario y solicitudes de reversa. |
| `supervisor.demo` | Supervisora Demo Uno | `supervisor` | Sí | Supervisa OBR-001 y OBR-003. |
| `supervisor2.demo` | Supervisor Demo Dos | `supervisor` | Sí | Supervisa solo OBR-002. |
| `tecnico.demo` | Técnica de prueba | `technician` | Sí | Asignada a OBR-001 y OBR-003. |
| `tecnico2.demo` | Técnico Demo Dos | `technician` | Sí | Asignado solo a OBR-002. |
| `consulta.demo` | Consulta Demo | `reader` | Sí | Solo lectura y bloqueo por intentos fallidos. |
| `consulta2.demo` | Consulta Demo Desactivable | `reader` | Sí | Se desactiva durante CP-04. |
| `tecnico.inactivo.demo` | Técnico Inactivo Demo | `technician` | No | Cuenta ya desactivada. |

### Clientes y proveedores

Los RUT repiten un dígito para que se vea que son ficticios. Todos tienen un dígito verificador válido. TER-05 tiene ficha de cliente y de proveedor, como permite el modelo de datos (tabla `tercero`).

| Tercero | RUT | Razón social | Ficha |
| --- | --- | --- | --- |
| TER-01 | 77.777.777-7 | Agrícola Los Aromos Demo SpA | Cliente CLI-01 |
| TER-02 | 88.888.888-8 | Frutícola Valle Itata Demo Ltda. | Cliente CLI-02 |
| TER-03 | 66.666.666-6 | Refrigeración Sur Demo SpA | Proveedor PRV-01 |
| TER-04 | 55.555.555-5 | Cobres y Aislantes Demo Ltda. | Proveedor PRV-02 |
| TER-05 | 99.999.999-9 | Servicios Térmicos Demo SpA | Cliente CLI-03 y proveedor PRV-03 |

Los proveedores tienen contacto (correo en dominio `.example`, teléfono `+56 9 0000 000N`) y una cuenta bancaria inventada (`DEMO-0000-000N`, Banco Demo).

### Bodega y artículos

Bodega BOD-01: Bodega Central Demo Chillán. El stock inicial es 0 y se forma solo con los ingresos M01 a M03. Los montos están en pesos chilenos, netos y sin IVA.

| Código | Artículo | Unidad | Mínimo | Crítico | Costo unitario |
| --- | --- | --- | --- | --- | --- |
| ART-001 | Gas refrigerante R-410A, cilindro 11,3 kg | UN | 10 | 5 | 85.000 |
| ART-002 | Filtro secador 3/8 pulgada | UN | 5 | 2 | 6.500 |
| ART-003 | Cañería de cobre 1/4 pulgada | M | 10 | 5 | 1.600 |

### Obras

| Código | Cliente | Estado | Supervisor | Técnicos | Fechas |
| --- | --- | --- | --- | --- | --- |
| OBR-001 | CLI-01 | `en_proceso` | `supervisor.demo` | `tecnico.demo` | 23-11-2026 a 04-12-2026 |
| OBR-002 | CLI-02 | `en_proceso` | `supervisor2.demo` | `tecnico2.demo` | 24-11-2026 a 11-12-2026 |
| OBR-003 | CLI-01 | `finalizada` | `supervisor.demo` | `tecnico.demo` | 02-11-2026 a 06-11-2026, cerrada el 09-11-2026 |

### Orden de compra

OC-DEMO-0001 a PRV-01 del 20-11-2026: 24 ART-001 a 85.000 y 6 ART-002 a 6.500. Total esperado: 2.079.000. Se recibe con la factura FAC-DEMO-1001 en los ingresos M01 y M02.

### Escenario base de inventario

Ejecutar los pasos en este orden, todos con `bodega.demo`. La columna de stock indica el saldo del artículo del paso después de ejecutarlo. Ningún paso deja el stock exactamente en un umbral, así que el resultado esperado de las alertas no depende de si la regla usa "menor que" o "menor o igual que".

| Paso | Movimiento | Resultado esperado | Stock después |
| --- | --- | --- | --- |
| M01 | Ingreso de 24 ART-001 desde PRV-01, FAC-DEMO-1001 | Aceptado | 24 |
| M02 | Ingreso de 6 ART-002 desde PRV-01, FAC-DEMO-1001 | Aceptado | 6 |
| M03 | Ingreso de 50 m ART-003 desde PRV-02, FAC-DEMO-2001 | Aceptado | 50 |
| M04 | Salida de 2 ART-001 a OBR-001 | Aceptado; entregado a OBR-001: 2 | 22 |
| M05 | Repetición exacta del envío M04 | Sin segundo descuento; entregado: 2 | 22 |
| M06 | Devolución de 1 ART-001 desde OBR-001 | Aceptado; entregado: 1 | 23 |
| M07 | Devolución de 2 ART-001 desde OBR-001 | Rechazado: supera lo entregado (1) | 23 |
| M08 | Salida de 30 ART-001 a OBR-001 | Rechazado: supera el stock | 23 |
| M09 | Devolución de 1 ART-001 desde OBR-002 | Rechazado: OBR-002 no recibió ART-001 | 23 |
| M10 | Salida de 1 ART-001 a OBR-003 | Rechazado: obra finalizada | 23 |
| M11 | Salida de 0 ART-001 a OBR-001 | Rechazado: cantidad no válida | 23 |
| M12 | Merma de 2 m ART-003, motivo "Tramo aplastado durante el traslado (demo)." | Aceptado | 48 |
| M13 | Merma de 1 m ART-003 sin motivo | Rechazado: falta el motivo | 48 |
| M14 | Salida de 2 ART-002 a OBR-001 | Aceptado; alerta de stock bajo | 4 |
| M15 | Salida de 3 ART-002 a OBR-001 | Aceptado; alerta de stock crítico | 1 |

Stock final esperado: ART-001 = 23, ART-002 = 1, ART-003 = 48. Costo neto de materiales de OBR-001: 1 ART-001 × 85.000 + 5 ART-002 × 6.500 = 117.500. Cada artículo tiene un solo costo de ingreso, así que este valor no depende del método de costeo que se acuerde en D4 y D12.

### Hojas de servicio

Todas usan 3 horas, salvo HS-D y HS-E (1 hora). El firmante ficticio es "Firmante Demo", RUT 11.111.111-1.

| Hoja | Obra | Técnico | Fotos | Firma | Resultado esperado |
| --- | --- | --- | --- | --- | --- |
| HS-A | OBR-001 | `tecnico.demo` | 2 (antes, después) | Sí | No se envía; queda en borrador. |
| HS-B | OBR-001 | `tecnico.demo` | 3 | No | No se envía; queda en borrador. |
| HS-C | OBR-001 | `tecnico.demo` | 3 (antes, durante, después) | Sí | Se aprueba automáticamente. Declara 2 ART-002 sin descontar stock. |
| HS-D | OBR-002 | `tecnico.demo` | 3 | Sí | Rechazada: obra no asignada. |
| HS-E | OBR-003 | `tecnico.demo` | 3 | Sí | Rechazada: obra finalizada. |

### Cobros y pagos

Los vencimientos esperados valen para ejecuciones entre el 26-11-2026 y el 19-12-2026, ambas fechas incluidas. Ningún documento con saldo vence dentro de ese periodo, así que el resultado no depende de si el mismo día del vencimiento ya cuenta como vencido.

| Documento | Contraparte | Monto | Vence | Abonos o pagos | Saldo esperado | Vencido |
| --- | --- | --- | --- | --- | --- | --- |
| CXC-01 (FV-DEMO-0001, OBR-003) | CLI-01 | 100.000 | 25-11-2026 | ABO-01: 30.000, TRANSF-DEMO-11 | 70.000 | Sí |
| CXC-02 (FV-DEMO-0002, OBR-002) | CLI-02 | 50.000 | 15-01-2027 | Ninguno | 50.000 | No |
| CXC-03 (FV-DEMO-0003) | CLI-03 | 40.000 | 20-11-2026 | ABO-02: 40.000, TRANSF-DEMO-12 | 0 | No (pagado) |
| CXP-01 (FAC-DEMO-2001) | PRV-02 | 80.000 | 20-12-2026 | PAG-01: 20.000, TRANSF-DEMO-21 | 60.000 | No |
| CXP-02 (FAC-DEMO-1001, OC-DEMO-0001) | PRV-01 | 2.079.000 | 20-12-2026 | Ninguno | 2.079.000 | No |

FAC-DEMO-2001 corresponde al ingreso M03 (50 m × 1.600 = 80.000). FAC-DEMO-1001 corresponde a M01 y M02 (2.079.000).

### Entradas inválidas

| Uso | Valor |
| --- | --- |
| Usuario inexistente | `noexiste.demo` |
| Código de artículo inexistente | ART-999 |
| Documento de proveedor inexistente | FAC-DEMO-9999 |
| RUT con dígito verificador inválido | 77.777.777-8 |
| RUT equivalente al de TER-01 con otro formato | 77777777-7 |
| Código de artículo duplicado | ART-001 |
| Cantidades no válidas | 0 y -1 |
| Montos no válidos | 0 y -5.000 |
| Umbrales no válidos | mínimo 5 con crítico 8; mínimo -1 |

## Formato de carga propuesto

Este formato es una propuesta. El cargador se construye cuando Francisco lo apruebe.

- El JSON usa claves naturales (`username`, RUT, código de artículo, código de obra) y referencias legibles (`TER-01`, `CLI-01`, `PRV-01`). La base genera sus propios id. Los nombres de campos se ajustan a los DTO de cada módulo cuando existan.
- Hoy existen en `master` las tablas `accounts` y `warehouses`. El resto se carga cuando exista su módulo: terceros, clientes y proveedores (B4/D1), artículos (D2), obras (D3), órdenes de compra (D9), cobros y pagos (D10/D11).
- Cuentas: el cargador pide la frase de prueba (por ejemplo, por una variable de entorno local), la guarda solo como hash Argon2id y no la imprime. Carga `isActive` tal como está en el JSON.
- Stock: no se escribe directamente. Se forma ejecutando M01 a M03 con la operación de ingreso de D4, porque el formulario de artículo no modifica existencias (D2).
- La carga debe poder repetirse sin duplicar registros y debe negarse a correr contra producción.

## Reglas pendientes

Estas reglas no están definidas en las tareas. Ningún caso inventa un resultado para ellas. Si un caso necesita suponer algo, lo dice en su precondición.

- Abonos o pagos mayores al saldo pendiente (D10, punto 3).
- Método de costo que conserva cada movimiento (D4, punto 5). Los datos están diseñados para no depender de él.
- Tarifa de horas de mano de obra (D12, punto 2).
- Proveedor de almacenamiento, tipos y tamaño máximo de archivos (B5).
- Si las alertas usan "menor que" o "menor o igual que" el umbral (D2 y D7). Los datos evitan ese límite exacto.
- Texto que contiene el código QR (D7, punto 1).
- Alerta a Gerencia por bloqueo de cuenta (pendiente en B3).
- Roles que pueden consultar la auditoría y los datos bancarios (D15 y D1). Las tareas sí exigen que un rol sin permiso no los obtenga, así que CP-13 supone que Bodega no ve datos bancarios y CP-59 que Técnico no consulta la auditoría. Si D1 o D15 deciden otra cosa, el caso se repite con una cuenta sin permiso.
- Cantidades con decimales por unidad de medida.

## Cómo llamar la API directamente

Algunos casos piden llamar una operación sin usar la pantalla, como lo haría un usuario que intenta saltarse un botón oculto.

Entorno local: el backend debe tener `FRONTEND_ORIGIN` igual a la dirección exacta con que se abre el frontend (por ejemplo `http://localhost:5173`, el puerto por defecto de Vite). El frontend se inicia con `OMEGA_LOGIN_ENABLED=true yarn dev` y envía `/api/` al backend. Si la dirección no coincide, toda operación que modifica datos responde 403 `REQUEST_ORIGIN_REJECTED`.

Iniciar sesión con la cuenta indicada, abrir la consola de las herramientas de desarrollo en esa pestaña y ejecutar:

```js
const response = await fetch('/api/auth/session', { credentials: 'same-origin' });
console.log(response.status, await response.text());
```

Para una operación que modifica datos, el navegador agrega el `Origin` y hay que enviar la cabecera `X-Omega-Request: 1`:

```js
const response = await fetch('/api/auth/accounts/ID/deactivate', {
  method: 'POST', credentials: 'same-origin', headers: { 'X-Omega-Request': '1' },
});
console.log(response.status, await response.text());
```

Reemplazar `ID` por el id numérico de la cuenta en la base de prueba (`SELECT id, username FROM accounts ORDER BY id;`). Guardar como evidencia el estado HTTP y el cuerpo de la respuesta, nunca la cookie.

La pantalla registra actividad cuando se hace clic o se escribe en la página, como máximo una vez por minuto, y eso mueve `idleExpiresAt`. Consultar la sesión no la mueve.

## Casos de prueba

Disponibilidad indica si la función ya existe en `master` al 13-12-2026. Estado guarda el resultado de la ronda V2: un caso "Bloqueado" indica qué falta y quién lo resuelve, y uno "No ejecutado" todavía no se prueba.

| ID | Caso | Tarea | Disponibilidad | Estado |
| --- | --- | --- | --- | --- |
| CP-01 | Inicio de sesión válido y recarga | B3 | Ejecutable | Aprobado |
| CP-02 | Credenciales inválidas con mensaje genérico | B3 | Ejecutable | Aprobado |
| CP-03 | Bloqueo temporal en el sexto intento | B3 | Ejecutable | Aprobado |
| CP-04 | Una cuenta desactivada pierde su sesión | B3 | Ejecutable | Aprobado |
| CP-05 | Bodega y Técnico no desactivan cuentas | B3 | Ejecutable | Aprobado |
| CP-06 | Finanzas no desactiva Gerencia ni su propia cuenta | B3 | Ejecutable | Aprobado |
| CP-07 | Se conserva la última cuenta activa de Gerencia | B3 | Ejecutable | Aprobado |
| CP-08 | Mutación sin cabecera de origen | B3 | Ejecutable | Aprobado |
| CP-09 | Cierre por inactividad | B3 | Ejecutable | Aprobado |
| CP-10 | Técnico no abre una obra ajena cambiando el id | D3 | Ejecutable | Aprobado |
| CP-11 | Supervisor solo ve las obras que supervisa | D3 | Ejecutable | Aprobado |
| CP-12 | Consulta no puede modificar datos | B4, D4 | Ejecutable | Aprobado |
| CP-13 | Bodega no recibe costos ni datos bancarios | D1, D2 | Ejecutable | Aprobado |
| CP-14 | Técnico y Bodega no acceden a cobros ni pagos | D10, D11 | Ejecutable | Aprobado |
| CP-15 | RUT equivalente no crea un segundo cliente | B4 | Ejecutable | Aprobado |
| CP-16 | RUT con dígito verificador inválido | B4, D1 | Ejecutable | Aprobado |
| CP-17 | Un mismo RUT como cliente y proveedor | B4, D1 | Ejecutable | Aprobado |
| CP-18 | Código de artículo duplicado | D2 | Ejecutable | Aprobado |
| CP-19 | Umbrales de stock inválidos | D2 | Ejecutable | Aprobado |
| CP-20 | El artículo no permite editar existencias | D2 | Ejecutable | Aprobado |
| CP-21 | Orden de compra con total calculado y sin cambio de stock | D9 | Ejecutable | Aprobado |
| CP-22 | Ingresos con documento de proveedor | D4 | Ejecutable | Aprobado |
| CP-23 | Salida de 2 a obra deja 22 | D4 | Ejecutable | Aprobado |
| CP-24 | Doble envío de la salida | D4 | Ejecutable | Aprobado |
| CP-25 | Devolución válida | D4 | Ejecutable | Aprobado |
| CP-26 | Devolución excesiva | D4 | Ejecutable | Aprobado |
| CP-27 | Salida mayor al stock | D4 | Ejecutable | Aprobado |
| CP-28 | Devolución desde una obra sin entregas | D4 | Ejecutable | Aprobado |
| CP-29 | Salida a obra finalizada | D4, D12 | Ejecutable | Aprobado |
| CP-30 | Cantidades no válidas | D4 | Ejecutable | Aprobado |
| CP-31 | Merma con y sin motivo | D4 | Ejecutable | Aprobado |
| CP-32 | Alertas de stock bajo y crítico | D7, D4 | Ejecutable | Aprobado |
| CP-33 | Código desconocido y cámara denegada | D7 | Ejecutable | Bloqueado |
| CP-34 | Un fallo no deja el stock a medias | D4 | Ejecutable | Aprobado |
| CP-35 | Un movimiento confirmado no se edita ni borra | D4 | Ejecutable | Aprobado |
| CP-36 | Bodega solicita una reversa pero no la autoriza | D5 | Ejecutable | Aprobado |
| CP-37 | Gerencia autoriza una sola reversa | D5 | Ejecutable | Aprobado |
| CP-38 | Rechazo de reversa | D5 | Ejecutable | Aprobado |
| CP-39 | Conteo físico con diferencia | D5 | Ejecutable | Aprobado |
| CP-40 | Costo neto de materiales de la obra | D12 | Ejecutable | Aprobado |
| CP-41 | Hoja con dos fotos | D6, B5 | Ejecutable | Aprobado |
| CP-42 | Hoja sin firma | D6 | Ejecutable | Aprobado |
| CP-43 | Hoja completa con aprobación automática | D6, B5 | Ejecutable | Aprobado |
| CP-44 | Doble envío de la hoja | D6 | Ejecutable | Aprobado |
| CP-45 | Hoja en obra ajena o finalizada | D6 | Ejecutable | Aprobado |
| CP-46 | Corrección de hoja con nueva versión | D6, D12 | Ejecutable | Aprobado |
| CP-47 | Archivo no permitido o sobre el límite | B5 | Ejecutable | Aprobado |
| CP-48 | Evidencia ajena por id o enlace | B5 | Ejecutable | Aprobado |
| CP-49 | Fallo de subida durante el envío | B5, D6 | Ejecutable | Aprobado |
| CP-50 | Abono parcial a una cuenta por cobrar | D10 | Ejecutable | Aprobado |
| CP-51 | Doble envío del abono | D10 | Ejecutable | Aprobado |
| CP-52 | Abono con monto no válido | D10 | Ejecutable | Aprobado |
| CP-53 | Cálculo de vencimientos | D10 | Ejecutable | Aprobado |
| CP-54 | Pago parcial a proveedor | D11 | Ejecutable | Aprobado |
| CP-55 | Doble envío del pago | D11 | Ejecutable | Aprobado |
| CP-56 | Pago no válido o con referencia inexistente | D11 | Ejecutable | Aprobado |
| CP-57 | Una salida queda en la auditoría | D15 | Ejecutable | Aprobado |
| CP-58 | Aprobación automática con actor Sistema | D15, D6 | Ejecutable | Aprobado |
| CP-59 | Rol sin permiso no consulta la auditoría | D15 | Ejecutable | Aprobado |
| CP-60 | Gerencia reactiva sin restaurar sesiones | B3 | Ejecutable | Aprobado |

Tareas: B3 [backend #11](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11) y [frontend #13](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/13) · B4 [frontend #16](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/16) · B5 [backend #12](https://github.com/PDePanchito/proyecto_integrado_backend/issues/12) · D1 [frontend #18](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/18) · D2 [frontend #19](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/19) · D3 [frontend #20](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/20) · D4 [backend #14](https://github.com/PDePanchito/proyecto_integrado_backend/issues/14) · D5 [backend #15](https://github.com/PDePanchito/proyecto_integrado_backend/issues/15) · D6 [frontend #21](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/21) · D7 [frontend #22](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/22) · D9 [frontend #24](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/24) · D10 [frontend #25](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/25) · D11 [frontend #26](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/26) · D12 [backend #16](https://github.com/PDePanchito/proyecto_integrado_backend/issues/16) · D15 [backend #18](https://github.com/PDePanchito/proyecto_integrado_backend/issues/18).

### A. Acceso y permisos

### CP-01 · Inicio de sesión válido y recarga

- **Tarea:** B3 · HU-37
- **Disponibilidad:** Ejecutable con la API de `master` y el inicio de sesión del frontend.
- **Precondición:** Datos cargados. Navegador sin sesión de Omega.
- **Pasos:**
  1. Iniciar sesión con `tecnico.demo` y la frase de prueba. Anotar la hora.
  2. Recargar la página.
  3. Consultar `GET /api/auth/session` desde la consola.
- **Resultado esperado:** Entra a la navegación del rol Técnico y sigue dentro después de recargar. La consulta responde 200 con `user.role` igual a `technician` y `user.displayName` igual a "Técnica de prueba". `expiresAt` queda 8 horas después de la hora anotada en el paso 1. `idleExpiresAt` queda 30 minutos después del inicio o de la última actividad registrada en la página.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `c674a23`. `tecnico.demo` inició sesión con 200. La sesión respondió `user.role` `technician` y `user.displayName` "Técnica de prueba", con `expiresAt` 8 horas e `idleExpiresAt` 30 minutos después del inicio. Una segunda consulta respondió 200 sin mover `idleExpiresAt`. En el navegador apareció la navegación de Técnico y siguió visible después de recargar. Variante del 12-12-2026 en el sitio publicado (Francisco): con un Técnico de prueba, recargar y abrir una segunda pestaña conservó la sesión y sus dos vencimientos.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-01/api.json) · [captura con sesión](evidence/mvp-v2/CP-01/cp01-01-tecnico-autenticado.png) · [captura tras recargar](evidence/mvp-v2/CP-01/cp01-02-tras-recarga.png) · [variante publicada](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7655626078)
- **Estado:** Aprobado

### CP-02 · Credenciales inválidas con mensaje genérico

- **Tarea:** B3 · HU-37
- **Disponibilidad:** Ejecutable con la API de `master` y el inicio de sesión del frontend.
- **Precondición:** Datos cargados. Herramientas de desarrollo abiertas en la pestaña de red.
- **Pasos:**
  1. Iniciar sesión con `tecnico.demo` y una frase incorrecta.
  2. Iniciar sesión con `noexiste.demo` y cualquier frase.
  3. Iniciar sesión con `tecnico.inactivo.demo` y la frase de prueba correcta.
  4. Comparar las tres respuestas de `POST /api/auth/login`.
- **Resultado esperado:** Las tres responden 401 con el mismo cuerpo `{"code":"INVALID_CREDENTIALS","message":"Invalid username or password."}`. La pantalla muestra "No pudimos iniciar sesión. Revisa tu usuario y contraseña. Si el problema continúa, contacta a la persona administradora." Nada indica si la cuenta existe o está desactivada.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `c674a23`. Los tres intentos (`tecnico.demo` con frase incorrecta, `noexiste.demo` y `tecnico.inactivo.demo` con la frase correcta) respondieron 401 con el mismo cuerpo `{"code":"INVALID_CREDENTIALS","message":"Invalid username or password."}`. La pantalla mostró el aviso esperado, sin indicar si la cuenta existe o está desactivada.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-02/api.json) · [captura del aviso](evidence/mvp-v2/CP-02/cp02-01-mensaje-generico.png)
- **Estado:** Aprobado

### CP-03 · Bloqueo temporal en el sexto intento

- **Tarea:** B3 · HU-37
- **Disponibilidad:** Ejecutable con la API de `master`. La alerta a Gerencia todavía no existe y no se verifica aquí.
- **Precondición:** `consulta.demo` sin intentos fallidos recientes. Reloj a mano. Deja la cuenta bloqueada 15 minutos.
- **Pasos:**
  1. Intentar cinco veces con `consulta.demo` y una frase incorrecta.
  2. Hacer el sexto intento con la frase correcta. Anotar la hora.
  3. Antes de 15 minutos, intentar otra vez con la frase correcta.
  4. Cuando pasen 15 minutos desde el sexto intento, intentar con la frase correcta.
  5. Como Gerencia, consultar `/api/audit/events?module=auth&action=auth.account_locked` para la ventana del ensayo. Repetir la consulta con otro rol.
- **Resultado esperado:** Los pasos 1 a 3 responden 401 con el mismo cuerpo de CP-02, incluido el sexto intento con la frase correcta. El bloqueo vence a los 15 minutos contados desde el sexto intento. El paso 4 responde 200 e inicia sesión. Gerencia ve un solo aviso para esa cuenta y el otro rol recibe 403.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `consulta.demo`, los cinco intentos con frase incorrecta respondieron 401 `INVALID_CREDENTIALS`, con el mismo cuerpo de CP-02. El sexto intento, con la frase correcta, a las 15:16:25 (hora de Chile), respondió igual y bloqueó la cuenta hasta las 15:31:25. El paso 3, cinco minutos después, respondió 401 y no cambió esa hora. El paso 4, a los 15 min 45 s del sexto intento, respondió 200, inició sesión y dejó los intentos fallidos en 0.
- **Evidencia:** [Respuestas de la API y estado de la cuenta en cada paso](evidence/mvp-v2/CP-03/api.json)
- **Estado:** Aprobado

### CP-04 · Una cuenta desactivada pierde su sesión

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Navegador A con sesión de `consulta2.demo`. Navegador B (u otra ventana privada) con sesión de `gerencia.demo`. Id de `consulta2.demo` obtenido de la base de prueba.
- **Pasos:**
  1. En B, llamar `POST /api/auth/accounts/ID/deactivate` con el id de `consulta2.demo`.
  2. En B, repetir la misma llamada.
  3. Volver a la ventana A sin recargarla.
  4. En A, consultar `GET /api/auth/session` desde la consola.
  5. En A, intentar iniciar sesión otra vez con `consulta2.demo`.
- **Resultado esperado:** Los pasos 1 y 2 responden 204. `account_deactivation_events` guarda una sola fila con `outcome = 'deactivated'` para esa cuenta. En el paso 3 la pantalla oculta el contenido y muestra "Tu sesión terminó. Inicia sesión de nuevo para continuar." El paso 4 responde 401 `SESSION_REQUIRED`. El paso 5 responde 401 `INVALID_CREDENTIALS`.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `c674a23`. Gerencia desactivó a `consulta2.demo` dos veces: 204 y 204. `account_deactivation_events` quedó con una sola fila `deactivated` (actor 1, destino 10). En la ventana de `consulta2.demo`, sin recargar, el primer clic llevó al inicio de sesión con "Tu sesión terminó. Inicia sesión de nuevo para continuar." Desde esa ventana, `GET /api/auth/session` respondió 401 `SESSION_REQUIRED` y el nuevo inicio de sesión respondió 401 `INVALID_CREDENTIALS`. La parte de pantalla se hizo en una segunda corrida sobre la base reiniciada. Variante del 12-12-2026 en CI (Francisco): al desactivar al Técnico, dos sesiones independientes recibieron 401 y siguieron rechazadas tras la reactivación. Pendiente aparte: repetirlo entre dispositivos físicos.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-04/api.json) · [segunda corrida con pantalla](evidence/mvp-v2/CP-04/api-pantalla.json) · [captura de sesión terminada](evidence/mvp-v2/CP-04/cp04-01-sesion-terminada.png) · [variante en CI](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7657528466)
- **Estado:** Aprobado

### CP-05 · Bodega y Técnico no desactivan cuentas

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos recién cargados. Id de `tecnico2.demo` obtenido de la base de prueba.
- **Pasos:**
  1. Con sesión de `bodega.demo`, llamar `POST /api/auth/accounts/ID/deactivate` con el id de `tecnico2.demo`.
  2. Repetir con sesión de `tecnico.demo`.
  3. Iniciar sesión con `tecnico2.demo`.
- **Resultado esperado:** Los pasos 1 y 2 responden 403 `FORBIDDEN`. El paso 3 inicia sesión porque la cuenta sigue activa.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. `bodega.demo` y `tecnico.demo` intentaron desactivar a `tecnico2.demo` y ambos recibieron 403 `FORBIDDEN`. Después `tecnico2.demo` inició sesión con 200.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-05/api.json)
- **Estado:** Aprobado

### CP-06 · Finanzas no desactiva Gerencia ni su propia cuenta

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos recién cargados. Id de `gerencia2.demo` y de `finanzas.demo`.
- **Pasos:**
  1. Con sesión de `finanzas.demo`, llamar `POST /api/auth/accounts/ID/deactivate` con el id de `gerencia2.demo`.
  2. Repetir con el id de `finanzas.demo`.
  3. Consultar `GET /api/auth/session` con la sesión de `finanzas.demo`.
- **Resultado esperado:** Los pasos 1 y 2 responden 404 `NOT_FOUND`. El paso 3 responde 200: ambas cuentas siguen activas.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. `finanzas.demo` recibió 404 `NOT_FOUND` al desactivar a `gerencia2.demo` y al desactivarse a sí misma. Su consulta de sesión siguió en 200 y ambas cuentas quedaron activas en la base.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-06/api.json)
- **Estado:** Aprobado

### CP-07 · Se conserva la última cuenta activa de Gerencia

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`. Recargar los datos después.
- **Precondición:** Datos recién cargados. Sesión de `gerencia.demo`. Id de `gerencia.demo` y de `gerencia2.demo`.
- **Pasos:**
  1. Llamar `POST /api/auth/accounts/ID/deactivate` con el id de `gerencia2.demo`.
  2. Llamar la misma operación con el id de `gerencia.demo`.
  3. Consultar `GET /api/auth/session`.
- **Resultado esperado:** El paso 1 responde 204. El paso 2 responde 409 `LAST_ACTIVE_MANAGER`. El paso 3 responde 200: `gerencia.demo` sigue activa y con sesión.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. `gerencia.demo` desactivó a `gerencia2.demo` con 204. Su propia desactivación respondió 409 `LAST_ACTIVE_MANAGER` y su consulta de sesión siguió en 200. Después se recargaron los datos del grupo.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-07/api.json)
- **Estado:** Aprobado

### CP-08 · Mutación sin cabecera de origen

- **Tarea:** B3
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Sesión de `gerencia.demo`. Entre los pasos usar solo la consola: un clic o una tecla en la página registra actividad y cambia `idleExpiresAt`.
- **Pasos:**
  1. Consultar `GET /api/auth/session` y anotar `idleExpiresAt`.
  2. Llamar `POST /api/auth/session/activity` sin la cabecera `X-Omega-Request`.
  3. Consultar otra vez `GET /api/auth/session`.
- **Resultado esperado:** El paso 2 responde 403 `REQUEST_ORIGIN_REJECTED`. `idleExpiresAt` del paso 3 es igual al del paso 1.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `gerencia.demo`, `POST /api/auth/session/activity` con `Origin` correcto y sin `X-Omega-Request` respondió 403 `REQUEST_ORIGIN_REJECTED`. `idleExpiresAt` fue el mismo antes y después.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-08/api.json)
- **Estado:** Aprobado

### CP-09 · Cierre por inactividad

- **Tarea:** B3 · HU-39
- **Disponibilidad:** Ejecutable con la API de `master` y el frontend.
- **Precondición:** Sesión nueva de `tecnico.demo`. Si hay un formulario disponible, dejarlo a medio llenar.
- **Pasos:**
  1. Consultar `GET /api/auth/session` y anotar `idleExpiresAt`.
  2. No hacer clic ni escribir en la página hasta pasar esa hora (unos 30 minutos).
  3. Volver a la pestaña e intentar navegar.
  4. Consultar `GET /api/auth/session` desde la consola.
- **Resultado esperado:** Al llegar a `idleExpiresAt`, sin recargar, la pantalla oculta el contenido protegido y muestra "Tu sesión terminó. Inicia sesión de nuevo para continuar." El paso 3 no recupera la sesión. El paso 4 responde 401 `SESSION_REQUIRED`. El formulario no conserva lo escrito.
- **Resultado real:** 12-12-2026, sitio publicado, corrida de Francisco con el Técnico de demostración y dos pestañas con texto sin enviar en los filtros. Tras 1.810 s de inactividad natural, sin cambiar el reloj, ambas pestañas mostraron el aviso de sesión terminada y el ingreso. Desaparecieron los formularios y el texto de prueba, también del almacenamiento local y de sesión. `GET /api/auth/session` respondió 401 `SESSION_REQUIRED`. En un primer intento, la auditoría registró un único vencimiento por inactividad. Antes, 11-12-2026, local, backend `cb6b98b`, por API: `idleExpiresAt` quedó 30 minutos después del inicio; la sesión respondió 200 antes y 401 `SESSION_REQUIRED` tras 31 minutos sin actividad. En esa corrida local el navegador automatizado mostró además el aviso «Sin conexión a internet», así que la parte de pantalla se acredita con la corrida publicada.
- **Evidencia:** [Corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7656989778) · [respuestas de la API locales](evidence/mvp-v2/CP-09/api.json)
- **Estado:** Aprobado

### CP-10 · Técnico no abre una obra ajena cambiando el id

- **Tarea:** D3 · HU-13, HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos cargados. Sesión de `tecnico.demo`.
- **Pasos:**
  1. Abrir la lista de obras.
  2. Abrir OBR-001 y anotar su id en la dirección o en la petición.
  3. Cambiar ese id por el de OBR-002 en la dirección y repetir la petición desde la consola.
- **Resultado esperado:** La lista muestra solo OBR-001 y OBR-003. El paso 3 responde 404 `NOT_FOUND` y no muestra datos de OBR-002.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `tecnico.demo`, la lista de obras respondió 200 solo con OBR-001 y OBR-003. El detalle de OBR-002 pedido por su id respondió 404 `NOT_FOUND`, sin datos de la obra. Variante del 12-12-2026 en el sitio publicado (Francisco): un segundo Técnico recibió 404 para la obra antes de asignarlo y después de retirar la asignación, y 200 solo mientras estuvo asignado.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-10/api.json) · [variante publicada](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7655773695)
- **Estado:** Aprobado

### CP-11 · Supervisor solo ve las obras que supervisa

- **Tarea:** D3 · HU-13, HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos cargados. Sesión de `supervisor2.demo`.
- **Pasos:**
  1. Abrir la lista de obras.
  2. Pedir directamente el detalle de OBR-001 por su id.
- **Resultado esperado:** La lista muestra solo OBR-002. El paso 2 responde 404 `NOT_FOUND`.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `supervisor2.demo`, la lista de obras respondió 200 solo con OBR-002. El detalle de OBR-001 pedido por su id respondió 404 `NOT_FOUND`.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-11/api.json)
- **Estado:** Aprobado

### CP-12 · Consulta no puede modificar datos

- **Tarea:** B4, D4 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** Datos cargados y escenario base hasta M03. Sesión de `consulta.demo`.
- **Pasos:**
  1. Llamar directamente la operación de crear cliente con razón social "Cliente Consulta Demo" y RUT 22.222.222-2.
  2. Llamar directamente la operación de salida de 1 ART-001 a OBR-001.
  3. Consultar la lista de clientes y el stock de ART-001 con `gerencia.demo`.
- **Resultado esperado:** Los pasos 1 y 2 responden 403 `FORBIDDEN`. No aparece el cliente nuevo y ART-001 sigue en 24.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API, con M01 a M03 cargados. Con `consulta.demo`, crear el cliente "Cliente Consulta Demo" y registrar la salida de 1 ART-001 a OBR-001 respondieron 403 `FORBIDDEN`. Con `gerencia.demo`, la lista de clientes no tiene el cliente nuevo y ART-001 sigue en 24.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-12/api.json)
- **Estado:** Aprobado

### CP-13 · Bodega no recibe costos ni datos bancarios

- **Tarea:** D1, D2
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos cargados. Sesión de `bodega.demo`. Supone que D1 no autoriza a Bodega a ver datos bancarios.
- **Pasos:**
  1. Abrir el detalle de ART-001 y revisar la respuesta de la API en la pestaña de red.
  2. Abrir el detalle de PRV-01 y revisar la respuesta de la API.
- **Resultado esperado:** La respuesta de ART-001 no contiene el costo 85.000 ni precios. La respuesta de PRV-01 no contiene la cuenta bancaria `DEMO-0000-0001`. No basta con que la pantalla los oculte.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `bodega.demo`, el detalle de ART-001 respondió 200 sin el campo de precio (`currentListPrice`) y sin el valor 85.000. El detalle de PRV-01 respondió 200 sin el campo `bankAccount` ni la cuenta `DEMO-0000-0001`. La lista de artículos, la búsqueda de inventario y el saldo de ART-001 tampoco traen precios ni costos. Los campos no vienen en la respuesta; no dependen de que la pantalla los oculte.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-13/api.json)
- **Estado:** Aprobado

### CP-14 · Técnico y Bodega no acceden a cobros ni pagos

- **Tarea:** D10, D11
- **Disponibilidad:** Ejecutable desde el 13-12-2026: D10 está en `master` desde el 12-12-2026 y D11 se integró en `master` ([backend #72](https://github.com/PDePanchito/proyecto_integrado_backend/pull/72)) y en `main` ([frontend #96](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/96)).
- **Precondición:** CXC-01 y CXP-01 cargados.
- **Pasos:**
  1. Con `tecnico.demo`, pedir directamente el detalle de CXC-01.
  2. Con `bodega.demo`, pedir directamente la lista de cuentas por pagar y el detalle de CXP-01.
- **Resultado esperado:** Todas las peticiones responden 403 `FORBIDDEN` y no incluyen montos ni saldos.
- **Resultado real:** 13-12-2026, local, backend `2044f38` y frontend `c7e9cf7`, en la misma copia de la base que CP-54 a CP-56. Las peticiones de `tecnico.demo` al detalle de CXC-01 y de `bodega.demo` a la lista de cuentas por pagar, al detalle de CXP-01 y a su historial respondieron 403 `FORBIDDEN`, sin montos ni saldos. En pantalla, ninguno de los dos perfiles ve Cobros ni Pagos a proveedores en el menú, y al abrir esas páginas directamente aparece "Acceso restringido". Variante del 13-12-2026 en el sitio publicado (frontend `c7e9cf7`, backend `2044f38`), con la factura de CP-54 ya registrada: la Técnica y Bodega de demostración recibieron 403 `FORBIDDEN`, sin montos ni saldos, en la lista, el detalle y el historial de cobros y de pagos a proveedores, respectivamente. En pantalla tampoco ven esas opciones y al abrirlas directamente aparece "Acceso restringido".
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-14/api.json) · [captura de Bodega](evidence/mvp-v2/CP-14/pantalla-bodega-pagos.png) · [captura de Técnico](evidence/mvp-v2/CP-14/pantalla-tecnico-cobros.png) · variante publicada: [respuestas de la API](evidence/mvp-v2/CP-14/publicado-api.json), [captura de Bodega](evidence/mvp-v2/CP-14/publicado-pantalla-bodega-pagos.png), [captura de Técnico](evidence/mvp-v2/CP-14/publicado-pantalla-tecnico-cobros.png)
- **Estado:** Aprobado

### B. Clientes, proveedores y artículos

### CP-15 · RUT equivalente no crea un segundo cliente

- **Tarea:** B4 · HU-01, HU-03
- **Disponibilidad:** Ejecutable con la API de `master` y el frontend de `main`.
- **Precondición:** CLI-01 cargado con RUT 77.777.777-7. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Crear un cliente con RUT `77777777-7` y razón social "Duplicado Demo".
  2. Recargar la lista de clientes.
- **Resultado esperado:** La API rechaza el alta por RUT duplicado y la pantalla lo explica junto al campo RUT, sin borrar lo escrito. La lista mantiene un solo cliente con ese RUT (CLI-01).
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `bec7a81`. Con `finanzas.demo`, el alta por API con RUT 77777777-7 respondió 400 `VALIDATION_FAILED` (`rut`: `DUPLICATE`). En el formulario, el alta con razón social "Duplicado Demo" no se guardó: el error apareció junto al campo RUT ("Este RUT ya está registrado…") y se conservó todo lo escrito. Al recargar, la lista siguió con un solo cliente con ese RUT (CLI-01), y la base lo confirmó.
- **Evidencia:** [Respuesta de la API](evidence/mvp-v2/CP-15/api.json) · [captura del error](evidence/mvp-v2/CP-15/pantalla-rut-duplicado.png) · [captura de la lista](evidence/mvp-v2/CP-15/pantalla-listado-un-cliente.png)
- **Estado:** Aprobado

### CP-16 · RUT con dígito verificador inválido

- **Tarea:** B4, D1 · HU-01, HU-02
- **Disponibilidad:** Ejecutable con la API de `master` y el frontend de `main`. El formulario de proveedores todavía no está en `main`: se probó en la rama del [PR #40 del frontend](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/40).
- **Precondición:** Sesión de `finanzas.demo`.
- **Pasos:**
  1. Crear un cliente con RUT 77.777.777-8.
  2. Crear un proveedor con RUT 77.777.777-8.
  3. Repetir ambas altas llamando directamente la API, sin pasar por el formulario.
- **Resultado esperado:** Las cuatro altas se rechazan con un error de validación del RUT. No se guarda ningún registro.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`. Con `finanzas.demo`, las altas por API de cliente y de proveedor con RUT 77.777.777-8 respondieron 400 `VALIDATION_FAILED` (`rut`: `INVALID_FORMAT`). En el formulario de clientes (frontend `bec7a81`) y en el de proveedores (rama del PR #40, `14987d6`), el RUT se rechazó en el navegador, sin enviar la petición, con el error junto al campo y lo escrito conservado. La base no tiene ningún tercero con ese RUT.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-16/api.json) · [captura del cliente](evidence/mvp-v2/CP-16/pantalla-cliente-rut-invalido.png) · [captura del proveedor](evidence/mvp-v2/CP-16/pantalla-proveedor-rut-invalido.png)
- **Estado:** Aprobado

### CP-17 · Un mismo RUT como cliente y proveedor

- **Tarea:** B4, D1 · HU-01, HU-02
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** CLI-03 cargado con RUT 99.999.999-9. PRV-03 sin cargar.
- **Pasos:**
  1. Con `finanzas.demo`, crear el proveedor PRV-03 con el RUT 99.999.999-9.
  2. Consultar la base de prueba por ese RUT.
- **Resultado esperado:** El alta se acepta. Hay un solo tercero con ese RUT, enlazado a una ficha de cliente y a una de proveedor.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `finanzas.demo`, el alta de PRV-03 con RUT 99.999.999-9 respondió 201. El cliente CLI-03 y el nuevo proveedor PRV-03 quedaron en el mismo tercero (`partyId` 3), y una consulta de solo lectura a la base mostró un solo tercero con ese RUT, con una ficha de cliente y una de proveedor.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-17/api.json) · [consulta a la base](evidence/mvp-v2/CP-17/base.txt)
- **Estado:** Aprobado

### CP-18 · Código de artículo duplicado

- **Tarea:** D2
- **Disponibilidad:** Ejecutable con la API de `master` y el frontend de `main`.
- **Precondición:** ART-001 cargado. Sesión con permiso para crear artículos.
- **Pasos:**
  1. Crear un artículo con código ART-001 y nombre "Duplicado Demo".
  2. Recargar el catálogo.
- **Resultado esperado:** La API rechaza el código duplicado y la pantalla lo explica. El catálogo tiene un solo ART-001.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `bec7a81`, con `gerencia.demo` (crear artículos es solo de Gerencia). El formulario con código ART-001 y nombre "Duplicado Demo" no se guardó: la API respondió 409 `ITEM_CODE_TAKEN` y la pantalla mostró "Este código ya está asignado a otro artículo." junto al campo Código, con lo escrito conservado. El catálogo y la base siguen con un solo ART-001.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-18/api.json) · [captura del error](evidence/mvp-v2/CP-18/pantalla-codigo-duplicado.png) · [captura del catálogo](evidence/mvp-v2/CP-18/pantalla-catalogo-un-art001.png)
- **Estado:** Aprobado

### CP-19 · Umbrales de stock inválidos

- **Tarea:** D2
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** ART-002 cargado con mínimo 5 y crítico 2.
- **Pasos:**
  1. Editar ART-002 con mínimo 5 y crítico 8.
  2. Editar ART-002 con mínimo -1 y crítico 0.
  3. Recargar el detalle de ART-002.
- **Resultado esperado:** Ambos cambios se rechazan. ART-002 conserva mínimo 5 y crítico 2.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API, con `gerencia.demo` (editar artículos es solo de Gerencia). Mínimo 5 y crítico 8 se rechazó con 400 `VALIDATION_FAILED` (`criticalStock`: `OUT_OF_RANGE`). Mínimo -1 y crítico 0 se rechazó con 400 `VALIDATION_FAILED` (`minimumStock`: `INVALID_FORMAT`). Al recargar, ART-002 conservó mínimo 5 y crítico 2, sin cambio de versión.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-19/api.json)
- **Estado:** Aprobado

### CP-20 · El artículo no permite editar existencias

- **Tarea:** D2
- **Disponibilidad:** Ejecutable con la API de `master` y el frontend de `main`.
- **Precondición:** Escenario base hasta M04 (ART-001 en 22).
- **Pasos:**
  1. Abrir la edición de ART-001.
  2. Enviar directamente a la API una edición de ART-001 que incluya un campo de stock con valor 100.
  3. Consultar el stock de ART-001.
- **Resultado esperado:** El formulario muestra el stock solo como lectura. La API rechaza el campo con 400 `VALIDATION_FAILED`, siguiendo la validación estricta de B1. ART-001 sigue en 22.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `c674a23`, con ART-001 en 22. El formulario de edición de ART-001 no tiene campo de existencias y avisa que solo cambian con movimientos; la ficha las muestra como solo lectura. La edición por API con `stock` 100 respondió 400 `VALIDATION_FAILED` (`UNEXPECTED_PARAMETER`) y ART-001 siguió en 22. La captura de la ficha se tomó después de CP-25, con ART-001 en 23.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-20/api.json) · [captura del formulario](evidence/mvp-v2/CP-20/edit-form.png) · [captura de la ficha](evidence/mvp-v2/CP-20/ficha-existencias.png)
- **Estado:** Aprobado

### C. Inventario

### CP-21 · Orden de compra con total calculado y sin cambio de stock

- **Tarea:** D9 · HU-21
- **Disponibilidad:** Ejecutable desde el 12-12-2026: D9 se integró en `master` ([backend #51](https://github.com/PDePanchito/proyecto_integrado_backend/pull/51) y [backend #70](https://github.com/PDePanchito/proyecto_integrado_backend/pull/70)) y en `main` ([frontend #93](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/93)) después de la ronda del 11-12.
- **Precondición:** Datos cargados, sin ejecutar M01. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Crear OC-DEMO-0001 a PRV-01 con 24 ART-001 a 85.000 y 6 ART-002 a 6.500.
  2. Recargar la orden.
  3. Consultar el stock de ART-001 y ART-002.
- **Resultado esperado:** La API calcula el total 2.079.000. Después de recargar se conservan proveedor, líneas y total. ART-001 y ART-002 siguen en 0.
- **Resultado real:** 12-12-2026, local, backend `998c57c` y frontend `9e9d7d1`, sobre su propia copia de la base. Con `finanzas.demo`, OC-DEMO-0001 se registró en Órdenes de compra a PRV-01 con 24 ART-001 a 85.000 y 6 ART-002 a 6.500, y la API calculó 2.079.000. Después de recargar la página, la orden conserva proveedor, líneas y total. ART-001 y ART-002 siguen en 0 (consultado como `bodega.demo`), sin movimientos de inventario y con el mismo precio de lista. Antes, la prueba automatizada de backend #70 (`c6bda18`) había comprobado lo mismo en CI.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-21/api.json) · [captura al registrar](evidence/mvp-v2/CP-21/pantalla-orden-registrada.png) · [captura tras recargar](evidence/mvp-v2/CP-21/pantalla-orden-tras-recargar.png) · [prueba automatizada](https://github.com/PDePanchito/proyecto_integrado_backend/blob/c6bda18/test/postgres/purchase-orders-http.test.mjs)
- **Estado:** Aprobado

### CP-22 · Ingresos con documento de proveedor

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos cargados, stock en 0. Sesión de `bodega.demo`.
- **Pasos:**
  1. Ejecutar M01, M02 y M03.
  2. Abrir el historial de cada artículo.
- **Resultado esperado:** ART-001 queda en 24, ART-002 en 6 y ART-003 en 50. Cada movimiento conserva tipo, proveedor, documento, cantidad, autor `bodega.demo` y fecha.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API, con la base recién cargada. Con `bodega.demo`, M01, M02 y M03 respondieron 201 y dejaron ART-001 en 24, ART-002 en 6 y ART-003 en 50. El historial de cada artículo conserva tipo, proveedor (PRV-01 o PRV-02), documento (FAC-DEMO-1001 o FAC-DEMO-2001), cantidad, autor `bodega.demo` y fecha.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-22/api.json)
- **Estado:** Aprobado

### CP-23 · Salida de 2 a obra deja 22

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** CP-22 ejecutado (ART-001 en 24).
- **Pasos:**
  1. Ejecutar M04.
  2. Consultar el stock de ART-001 y el historial de OBR-001.
- **Resultado esperado:** ART-001 queda en 22. OBR-001 tiene un único movimiento de salida de 2 ART-001 con autor y fecha.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. M04 respondió 201 y ART-001 quedó en 22. El historial de OBR-001 tiene un solo movimiento de salida de 2 ART-001, con autor `bodega.demo` y fecha.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-23/api.json)
- **Estado:** Aprobado

### CP-24 · Doble envío de la salida

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** CP-23 ejecutado (ART-001 en 22).
- **Pasos:**
  1. Ejecutar M05: reenviar la misma petición de M04 desde la pestaña de red, o pulsar dos veces el botón de registrar al hacer M04.
  2. Consultar el stock de ART-001 y el historial de OBR-001.
- **Resultado esperado:** ART-001 sigue en 22. OBR-001 sigue con un solo movimiento de 2 ART-001.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. El reenvío de M04 con la misma clave de envío (M05) respondió 201 con el mismo movimiento de M04, sin crear otro. ART-001 siguió en 22 y OBR-001 con un solo movimiento de salida.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-24/api.json)
- **Estado:** Aprobado

### CP-25 · Devolución válida

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** CP-24 ejecutado (ART-001 en 22, entregado a OBR-001: 2).
- **Pasos:**
  1. Ejecutar M06.
  2. Consultar el stock de ART-001 y lo entregado a OBR-001.
- **Resultado esperado:** ART-001 queda en 23. El saldo entregado a OBR-001 queda en 1.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. M06 respondió 201: ART-001 quedó en 23 y lo entregado a OBR-001 en 1.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-25/api.json)
- **Estado:** Aprobado

### CP-26 · Devolución excesiva

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** CP-25 ejecutado (ART-001 en 23, entregado a OBR-001: 1).
- **Pasos:**
  1. Ejecutar M07.
  2. Consultar el stock de ART-001 y el historial de OBR-001.
- **Resultado esperado:** La devolución se rechaza con un mensaje que indica que supera lo entregado. ART-001 sigue en 23, lo entregado sigue en 1 y no aparece un movimiento nuevo.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. M07 se rechazó con 409 `EXCESS_RETURN`, el código del contrato para una devolución mayor a lo entregado. ART-001 siguió en 23, lo entregado en 1 y OBR-001 no tiene movimientos nuevos. No se revisó el mensaje en pantalla.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-26/api.json)
- **Estado:** Aprobado

### CP-27 · Salida mayor al stock

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** ART-001 en 23.
- **Pasos:**
  1. Ejecutar M08.
  2. Consultar el stock de ART-001 y los movimientos de OBR-001, incluidos borradores.
- **Resultado esperado:** La salida se rechaza por stock insuficiente. ART-001 sigue en 23 y no queda ningún movimiento nuevo ni borrador.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. M08 se rechazó con 409 `INSUFFICIENT_STOCK`. ART-001 siguió en 23 y su historial no cambió. El inventario no guarda borradores de movimientos.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-27/api.json)
- **Estado:** Aprobado

### CP-28 · Devolución desde una obra sin entregas

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** ART-001 en 23. OBR-002 no ha recibido ART-001.
- **Pasos:**
  1. Ejecutar M09.
  2. Consultar el stock de ART-001.
- **Resultado esperado:** La devolución se rechaza. ART-001 sigue en 23.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. M09 se rechazó con 409 `EXCESS_RETURN` porque OBR-002 no tiene entregas de ART-001. ART-001 siguió en 23.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-28/api.json)
- **Estado:** Aprobado

### CP-29 · Salida a obra finalizada

- **Tarea:** D4, D12 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** ART-001 en 23. OBR-003 en estado `finalizada`.
- **Pasos:**
  1. Ejecutar M10.
  2. Consultar el stock de ART-001 y el historial de OBR-003.
- **Resultado esperado:** La salida se rechaza porque la obra está finalizada. ART-001 sigue en 23 y OBR-003 no tiene movimientos nuevos.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. M10 se rechazó con 409 `JOB_CLOSED`. ART-001 siguió en 23 y OBR-003 no tiene movimientos.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-29/api.json)
- **Estado:** Aprobado

### CP-30 · Cantidades no válidas

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** ART-001 en 23.
- **Pasos:**
  1. Ejecutar M11 (salida de 0).
  2. Repetir la salida con cantidad -1, también llamando directamente la API.
  3. Consultar el stock de ART-001.
- **Resultado esperado:** Todas las salidas se rechazan con un error de validación de la cantidad. ART-001 sigue en 23.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Las salidas con cantidad 0 (M11) y -1 se rechazaron con 400 `VALIDATION_FAILED` (`lines.0.quantity`: `OUT_OF_RANGE`). ART-001 siguió en 23.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-30/api.json)
- **Estado:** Aprobado

### CP-31 · Merma con y sin motivo

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** ART-003 en 50.
- **Pasos:**
  1. Ejecutar M12.
  2. Ejecutar M13.
  3. Consultar el stock y el historial de ART-003.
- **Resultado esperado:** M12 se acepta y conserva el motivo. M13 se rechaza por falta de motivo. ART-003 queda en 48 con un solo movimiento de merma.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. M12 respondió 201 y conserva su motivo. M13 se rechazó con 400 `VALIDATION_FAILED` (`reason`: `REQUIRED`). ART-003 quedó en 48 con un solo movimiento de merma.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-31/api.json)
- **Estado:** Aprobado

### CP-32 · Alertas de stock bajo y crítico

- **Tarea:** D7, D4 · HU-07
- **Disponibilidad:** Ejecutable con la API de `master`, el frontend de `main` y el escenario base cargado.
- **Precondición:** ART-002 en 6. ART-001 en 23.
- **Pasos:**
  1. Ejecutar M14 y actualizar la vista de alertas.
  2. Ejecutar M15 y actualizar la vista de alertas.
- **Resultado esperado:** Después del paso 1, ART-002 queda en 4 y aparece con alerta de stock bajo. Después del paso 2, queda en 1 y aparece con alerta crítica. ART-001 no tiene alerta.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `c674a23`. La vista de alertas es la columna Alerta del catálogo de inventario. Tras M14, ART-002 quedó en 4 con alerta "Bajo". Tras M15 quedó en 1 con alerta "Crítico". ART-001, en 23, se muestra "Normal", sin alerta.
- **Evidencia:** [respuesta de M14](evidence/mvp-v2/CP-32/api-m14.json) · [respuesta de M15](evidence/mvp-v2/CP-32/api-m15.json) · [captura con alerta baja](evidence/mvp-v2/CP-32/alertas-bajo-columna.png) · [captura con alerta crítica](evidence/mvp-v2/CP-32/alertas-critico-columna.png) · [ART-001 sin alerta](evidence/mvp-v2/CP-33/qr-art001.png)
- **Estado:** Aprobado

### CP-33 · Código desconocido y cámara denegada

- **Tarea:** D7
- **Disponibilidad:** Ejecutable con el frontend de `main`. El paso 3 requiere un teléfono real.
- **Precondición:** Escenario base completo. Anotar el stock de ART-001.
- **Pasos:**
  1. En la búsqueda por código, ingresar ART-999.
  2. Volver a intentar con ART-001.
  3. Denegar el permiso de cámara y escribir ART-001 a mano.
  4. Consultar el stock y el historial de ART-001.
- **Resultado esperado:** ART-999 muestra un mensaje de código inexistente y permite intentar de nuevo. ART-001 se encuentra en los pasos 2 y 3. El stock y el historial de ART-001 no cambian.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `c674a23`, solo los pasos 1, 2 y 4. En la búsqueda por QR, ART-999 mostró "No encontramos ningún artículo con el código ART-999." con la opción de intentar de nuevo. ART-001 escrito a mano se encontró, con 23 en stock. El stock y el historial de ART-001 no cambiaron. No se probó la cámara: el navegador de prueba no tiene una.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-33/api.json) · [captura de ART-999](evidence/mvp-v2/CP-33/qr-art999.png) · [captura de ART-001](evidence/mvp-v2/CP-33/qr-art001.png)
- **Estado:** Bloqueado: falta el paso 3 en un teléfono real, con el permiso de cámara denegado. Lo completa Moisés con su teléfono; los pasos 1, 2 y 4 ya se verificaron.

### CP-34 · Un fallo no deja el stock a medias

- **Tarea:** D4
- **Disponibilidad:** Ejecutable con las pruebas automatizadas de `master`. Se verifica con una prueba automatizada del desarrollador, no a mano.
- **Precondición:** PR de D4 con una prueba que fuerza un fallo al guardar el movimiento.
- **Pasos:**
  1. Ejecutar `yarn test:postgres` en una base de prueba.
  2. Revisar la prueba que fuerza el fallo.
- **Resultado esperado:** La prueba pasa y comprueba que, tras el fallo, el stock y los movimientos quedan como antes.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`. Se ejecutó el archivo de inventario de `yarn test:postgres` (`test/postgres/inventory-http.test.mjs`) en una base de prueba desechable: 25 de 25 pruebas pasaron. La prueba que fuerza un fallo después de escribir el saldo y el precio comprueba que el saldo vuelve a 0, el precio no cambia y no queda ningún movimiento; después, la misma clave de envío se puede reutilizar.
- **Evidencia:** [salida de la prueba](evidence/mvp-v2/CP-34/test-output.txt)
- **Estado:** Aprobado

### CP-35 · Un movimiento confirmado no se edita ni borra

- **Tarea:** D4 · HU-10
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** M04 confirmado.
- **Pasos:**
  1. Con `bodega.demo` y con `gerencia.demo`, intentar editar la cantidad de M04 llamando directamente la API.
  2. Intentar borrar M04 de la misma forma.
  3. Consultar el historial de OBR-001.
- **Resultado esperado:** Todos los intentos se rechazan. M04 sigue con cantidad 2, autor y fecha originales.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `bodega.demo` y `gerencia.demo`, editar y borrar M04 respondieron 405 `MOVEMENT_IMMUTABLE` (`Allow: GET`) en los cuatro intentos. M04 sigue con cantidad 2, autor `bodega.demo` y fecha originales.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-35/api.json)
- **Estado:** Aprobado

### CP-36 · Bodega solicita una reversa pero no la autoriza

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** M12 confirmado (ART-003 en 48).
- **Pasos:**
  1. Con `bodega.demo`, solicitar la reversa de M12 sin motivo.
  2. Solicitarla con el motivo "Merma registrada por error (demo)."
  3. Con `bodega.demo`, intentar autorizar esa solicitud.
- **Resultado esperado:** El paso 1 se rechaza por falta de motivo. El paso 2 crea una solicitud pendiente. El paso 3 responde 403 `FORBIDDEN`. ART-003 sigue en 48.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API, después de cargar M01 a M15. Con `bodega.demo`, la solicitud de reversa de M12 sin motivo respondió 400 `VALIDATION_FAILED`; con el motivo indicado respondió 201 y quedó pendiente. El intento de `bodega.demo` de autorizarla respondió 403 `FORBIDDEN`. ART-003 siguió en 48. Además, 12-12-2026, prueba automatizada de API de Francisco con M01–M15 en PostgreSQL desechable: sin motivo respondió 400; con motivo quedó pendiente, Bodega recibió 403 al decidir y ART-003 siguió en 48 m.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-36/api.json) · [carga del escenario base](evidence/mvp-v2/escenario-base/api.json) · [CI del 12-12](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/49002143142/job/150721154676) · [prueba de #64](https://github.com/PDePanchito/proyecto_integrado_backend/blob/25c53dc/test/postgres/inventory-http.test.mjs#L789-L950)
- **Estado:** Aprobado

### CP-37 · Gerencia autoriza una sola reversa

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** CP-36 ejecutado (solicitud pendiente sobre M12).
- **Pasos:**
  1. Con `gerencia.demo`, autorizar la solicitud.
  2. Repetir la autorización.
  3. Consultar el stock y el historial de ART-003.
- **Resultado esperado:** ART-003 vuelve a 50. Existe un solo movimiento de reversa enlazado a M12 con motivo, fecha y usuario. M12 sigue consultable. El paso 2 no cambia el stock.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API, a continuación de CP-36. `gerencia.demo` autorizó la solicitud: 200, y ART-003 volvió a 50. La segunda autorización respondió 409 `ALREADY_DECIDED` y el stock siguió en 50. El historial de ART-003 tiene un solo movimiento de reversa, enlazado a M12 (`reversesId`), con motivo, fecha y usuario (Gerente Demo). M12 sigue consultable para Gerencia y Bodega. Además, 12-12-2026, prueba automatizada de API de Francisco con M01–M15 en PostgreSQL desechable: Gerencia recuperó los 2 m de M12; repetir la autorización devolvió el mismo comprobante y quedaron 50 m con una sola reversa.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-37/api.json) · [historial de ART-003](evidence/mvp-v2/CP-37/historial.json) · [CI del 12-12](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/49002143142/job/150721154676) · [prueba de #64](https://github.com/PDePanchito/proyecto_integrado_backend/blob/25c53dc/test/postgres/inventory-http.test.mjs#L789-L950)
- **Estado:** Aprobado

### CP-38 · Rechazo de reversa

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** M14 confirmado.
- **Pasos:**
  1. Con `bodega.demo`, solicitar la reversa de M14 con motivo.
  2. Con `gerencia.demo`, rechazarla con el motivo "La salida fue correcta (demo)."
  3. Consultar el stock de ART-002 y la solicitud.
- **Resultado esperado:** ART-002 no cambia. La solicitud queda rechazada con motivo, fecha y usuario.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `bodega.demo`, la solicitud de reversa de M14 con motivo respondió 201 y quedó pendiente. `gerencia.demo` la rechazó con motivo: respondió 200 y la solicitud quedó rechazada con el motivo, la fecha y el usuario de la decisión, sin movimiento de reversa. ART-002 siguió en 1. Además, 12-12-2026, prueba automatizada de API de Francisco con M01–M15 en PostgreSQL desechable: Gerencia rechazó la reversa de M14 y se conservaron motivo, fecha y actor sin cambiar saldos.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-38/api.json) · [CI del 12-12](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/49002143142/job/150721154676) · [prueba de #64](https://github.com/PDePanchito/proyecto_integrado_backend/blob/25c53dc/test/postgres/inventory-http.test.mjs#L789-L950)
- **Estado:** Aprobado

### CP-39 · Conteo físico con diferencia

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** Escenario base completo (ART-002 en 1).
- **Pasos:**
  1. Registrar un conteo físico de ART-002 con cantidad contada 0.
  2. Consultar el conteo y el historial de ART-002.
- **Resultado esperado:** Queda registrado el valor esperado 1, el contado 0 y la diferencia -1. El ajuste se resuelve con un movimiento trazable enlazado al conteo, con la autorización que defina D5.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API, con ART-002 en 1. `bodega.demo` registró el conteo con cantidad 0: 201, con esperado 1, contado 0 y diferencia -1, pendiente. `gerencia.demo` lo autorizó y ART-002 quedó en 0. El historial de ART-002 tiene un solo ajuste por conteo, enlazado al conteo (`countId` en el movimiento y `adjustmentMovementId` en el conteo), con motivo, fecha y usuario. Además, 12-12-2026, prueba automatizada de API de Francisco con M01–M15 en PostgreSQL desechable: ART-002 esperaba 1 y se contaron 0; la autorización y su reintento generaron un solo ajuste de −1.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-39/api.json) · [historial de ART-002](evidence/mvp-v2/CP-39/historial.json) · [CI del 12-12](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/49002143142/job/150721154676) · [prueba de #64](https://github.com/PDePanchito/proyecto_integrado_backend/blob/25c53dc/test/postgres/inventory-http.test.mjs#L789-L950)
- **Estado:** Aprobado

### CP-40 · Costo neto de materiales de la obra

- **Tarea:** D12
- **Disponibilidad:** Ejecutable con la API de `master` y el escenario base cargado.
- **Precondición:** Escenario base completo, M01 a M15.
- **Pasos:**
  1. Con `gerencia.demo`, consultar el costo de materiales de OBR-001.
- **Resultado esperado:** El costo neto de materiales es 117.500: 1 ART-001 (2 entregados menos 1 devuelto) a 85.000 y 5 ART-002 a 6.500. Los movimientos rechazados no suman.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API, con M01 a M15 recién cargados y antes de reversas o conteos. Con `gerencia.demo`, el costo de OBR-001 respondió 200 con materiales 117.500: ART-001 neto 85.000 (2 entregados, 1 devuelto) y ART-002 32.500 (5 entregados). Los movimientos rechazados no suman. Además, 12-12-2026, prueba automatizada de API de Francisco con M01–M15 en PostgreSQL desechable: la API de costos de OBR-001 devolvió 117.500 de materiales netos.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-40/api.json) · [carga del escenario base](evidence/mvp-v2/escenario-base/api.json) · [CI del 12-12](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/49002143142/job/150721154676) · [prueba de #64](https://github.com/PDePanchito/proyecto_integrado_backend/blob/25c53dc/test/postgres/inventory-http.test.mjs#L789-L950)
- **Estado:** Aprobado

### D. Hojas de servicio y evidencias

### CP-41 · Hoja con dos fotos

- **Tarea:** D6, B5 · HU-15, HU-18
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** Sesión de `tecnico.demo` en un teléfono o navegador.
- **Pasos:**
  1. Crear la hoja HS-A en OBR-001 con 2 fotos y la firma de "Firmante Demo".
  2. Intentar enviarla.
  3. Recargar y abrir la hoja.
- **Resultado esperado:** El envío se rechaza con un mensaje que pide tres fotos. La hoja queda en borrador con lo escrito y no aparece aprobada.
- **Resultado real:** Variante adaptada al conjunto publicado, 12-12-2026, API publicada (backend `e01fbc7`), corrida de Francisco en la obra sintética QA-D6-20261212-01 con el catálogo de prueba: la hoja con dos fotos y firma se rechazó con 400 en `photoFileIds` (`OUT_OF_RANGE`) y siguió el mismo borrador. Antes, 11-12-2026, local, backend `cb6b98b`, prueba parcial con el tipo marcador habilitado por un ajuste local: `tecnico.demo` subió 2 fotos y la firma, y creó HS-A en OBR-001 como borrador. Al enviarla, la API respondió 400 `VALIDATION_FAILED` en `photoFileIds` y la hoja siguió en borrador, sin aprobación. En pantalla, 12-12-2026, local, backend `998c57c` y frontend `1f8db47`, con la hoja 2 de OBR-001 de CP-49 (firma y dos fotos guardadas): la revisión antes de enviar mostró "Agrega y guarda al menos tres fotos válidas." con "Enviar hoja" deshabilitado, y la hoja siguió en borrador.
- **Evidencia:** [Captura con dos fotos](evidence/mvp-v2/CP-49/pantalla-envio-dos-fotos.png) · [corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) · [respuestas de la API locales](evidence/mvp-v2/CP-41/api.json)
- **Estado:** Aprobado

### CP-42 · Hoja sin firma

- **Tarea:** D6 · HU-15
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** Sesión de `tecnico.demo`.
- **Pasos:**
  1. Crear la hoja HS-B en OBR-001 con 3 fotos y sin firma.
  2. Intentar enviarla.
- **Resultado esperado:** El envío se rechaza con un mensaje que pide la firma. La hoja queda en borrador y no aparece aprobada.
- **Resultado real:** Variante adaptada al conjunto publicado, 12-12-2026, API publicada (backend `e01fbc7`), corrida de Francisco en la obra sintética QA-D6-20261212-01 con el catálogo de prueba: la hoja con tres fotos y sin firma se rechazó con 400 en `signatureFileId` (`REQUIRED`) y siguió el mismo borrador. Antes, 11-12-2026, local, backend `cb6b98b`, prueba parcial con el tipo marcador habilitado por un ajuste local: HS-B se creó en OBR-001 con 3 fotos y sin firma. Al enviarla, la API respondió 400 `VALIDATION_FAILED` con `signatureFileId` `REQUIRED` y la hoja siguió en borrador. En pantalla, 12-12-2026, local, backend `998c57c` y frontend `1f8db47`: con la hoja 3 de OBR-001 con tres fotos guardadas y sin firma, la revisión antes de enviar mostró "Agrega y guarda la firma del cliente." con "Enviar hoja" deshabilitado, y la hoja siguió en borrador.
- **Evidencia:** [Captura sin firma](evidence/mvp-v2/CP-42/pantalla-sin-firma.png) · [respuestas de la API en pantalla](evidence/mvp-v2/CP-42/api-pantalla.json) · [corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) · [respuestas de la API locales](evidence/mvp-v2/CP-42/api.json)
- **Estado:** Aprobado

### CP-43 · Hoja completa con aprobación automática

- **Tarea:** D6, B5 · HU-15, HU-18
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** Sesión de `tecnico.demo`. Anotar el stock de ART-002.
- **Pasos:**
  1. Crear la hoja HS-C en OBR-001: 3 horas, descripción, 2 ART-002 declarados, 3 fotos (antes, durante, después) y firma.
  2. Enviarla una vez.
  3. Con `gerencia.demo`, abrir la hoja.
  4. Consultar el stock de ART-002.
- **Resultado esperado:** Una sola petición deja la hoja aprobada con origen automático y fecha. Gerencia ve las tres fotos, el estado, la autora `tecnico.demo` y el origen automático. El stock de ART-002 no cambia.
- **Resultado real:** 12-12-2026, local, backend `998c57c` y frontend `1f8db47`, en pantalla con el catálogo de prueba y sobre su propia copia de la base. `tecnico.demo`, con el navegador al ancho de un teléfono (390 px), creó HS-C en OBR-001 con 3 horas, descripción, el tipo de prueba "Mantención preventiva" con su checklist, 2 ART-002, tres fotos (antes, durante y después) y la firma dibujada en la pantalla. Un solo envío la dejó aprobada con origen automático y fecha. Con `gerencia.demo`, la hoja aparece "Aprobada automáticamente", con la autora (Técnica de prueba, el nombre visible de `tecnico.demo`) y el origen automático con su fecha; las tres fotos y la firma se abren desde la pantalla. El stock de ART-002 siguió en 4, sin movimientos nuevos. Antes, por API: variante adaptada al conjunto publicado, 12-12-2026, API publicada (backend `e01fbc7`), corrida de Francisco en la obra sintética QA-D6-20261212-01 con el catálogo de prueba: tres fotos y firma dieron aprobación automática (versión 1, 3 h, tarifa 18.000, costo 54.000 CLP), sin materiales porque no había artículos activos. En CI del PR #61, `sheet-costing-http.test.mjs` cubrió la variante con 2 unidades declaradas: el saldo siguió en 4. Antes, 11-12-2026, local, backend `cb6b98b`, prueba parcial con el tipo marcador habilitado por un ajuste local: Con una tarifa de mano de obra creada antes, HS-C en OBR-001 (3 horas, descripción, 2 ART-002 declarados, 3 fotos y firma) quedó aprobada con un solo envío. La respuesta mostró origen automático, fecha de aprobación, autora `tecnico.demo` y las 3 fotos. Gerencia consultó los costos de OBR-001: una sola carga de 3 horas. No hubo movimientos de inventario, así que el stock de ART-002 no cambió.
- **Evidencia:** [Respuestas de la API en pantalla](evidence/mvp-v2/CP-43/api-pantalla.json) · [captura de la revisión](evidence/mvp-v2/CP-43/pantalla-revision.png) · [captura aprobada](evidence/mvp-v2/CP-43/pantalla-aprobada-tecnico.png) · [captura de Gerencia](evidence/mvp-v2/CP-43/pantalla-gerencia-hoja.png) · [fotos en Gerencia](evidence/mvp-v2/CP-43/pantalla-gerencia-fotos.png) · [foto abierta](evidence/mvp-v2/CP-43/pantalla-gerencia-foto-2.png) · [corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) · [CI del PR #61](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/48998007397/job/150707715496) · [respuestas de la API del 11-12](evidence/mvp-v2/CP-43/api.json) · [catálogo sin tipos habilitados al 11-12](evidence/mvp-v2/catalogo-hojas/api.json)
- **Estado:** Aprobado

### CP-44 · Doble envío de la hoja

- **Tarea:** D6 · HU-15
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** HS-C lista para enviar.
- **Pasos:**
  1. Pulsar dos veces el botón de enviar, o reenviar la misma petición desde la pestaña de red.
  2. Consultar las hojas de OBR-001 y las horas registradas.
- **Resultado esperado:** Existe una sola hoja HS-C aprobada y una sola carga de 3 horas.
- **Resultado real:** Variante adaptada al conjunto publicado, 12-12-2026, API publicada (backend `e01fbc7`), corrida de Francisco en la obra sintética QA-D6-20261212-01 con el catálogo de prueba: repetir la creación y el envío con su clave original devolvió la misma respuesta. Quedó una sola hoja, versión 1, con 3 h, tarifa 18.000 y costo 54.000 CLP. Antes, 11-12-2026, local, backend `cb6b98b`, prueba parcial con el tipo marcador habilitado por un ajuste local: La misma hoja HS-C se envió dos veces con la misma `Idempotency-Key`. Ambas respuestas fueron 200 con la misma versión y la misma fecha de aprobación. Quedó una sola versión aprobada, una sola carga de 3 horas en OBR-001 y un solo evento de aprobación en la auditoría. En pantalla, 12-12-2026, local, backend `998c57c` y frontend `1f8db47`, con la hoja 3 de OBR-001 ya firmada: el doble clic en "Enviar hoja" abrió una sola confirmación y el doble clic en "Enviar y aprobar automáticamente" mandó una sola petición. Quedó una sola versión aprobada, un evento de envío, uno de aprobación y una sola carga de 1 hora para esa hoja.
- **Evidencia:** [Captura tras el doble clic](evidence/mvp-v2/CP-44/pantalla-aprobada-doble-clic.png) · [respuestas de la API en pantalla](evidence/mvp-v2/CP-44/api-pantalla.json) · [corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) · [respuestas de la API locales](evidence/mvp-v2/CP-44/api.json)
- **Estado:** Aprobado

### CP-45 · Hoja en obra ajena o finalizada

- **Tarea:** D6 · HU-15, HU-38
- **Disponibilidad:** Ejecutable con la API de `master`. Los rechazos por obra ajena o finalizada no dependen del catálogo de tipos de servicio.
- **Precondición:** Sesión de `tecnico.demo`. Anotar el stock de los tres artículos.
- **Pasos:**
  1. Enviar HS-D en OBR-002 llamando directamente la API, porque la pantalla no debería ofrecer esa obra.
  2. Enviar HS-E en OBR-003.
  3. Consultar las hojas y el stock.
- **Resultado esperado:** HS-D responde 404 `NOT_FOUND`, como un registro fuera de alcance. HS-E se rechaza porque la obra está finalizada. No se crea ninguna hoja y el stock no cambia.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API y sin ajustes en el catálogo. `tecnico.demo` intentó crear HS-D en OBR-002, obra que no tiene asignada, y recibió 404 `NOT_FOUND`. HS-E en OBR-003, finalizada, recibió 409 `JOB_CLOSED`. Antes y después no había hojas ni movimientos de inventario, así que el stock de los tres artículos no cambió. Como control, el mismo cuerpo en OBR-001 respondió 400 porque el único tipo de servicio está deshabilitado (ver CP-41).
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-45/api.json)
- **Estado:** Aprobado

### CP-46 · Corrección de hoja con nueva versión

- **Tarea:** D6, D12 · HU-15
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** HS-C aprobada con 3 horas.
- **Pasos:**
  1. Con `tecnico.demo`, corregir HS-C para registrar 4 horas.
  2. Intentar enviar la corrección sin firma nueva.
  3. Enviarla con firma nueva y tres fotos.
  4. Abrir la hoja original y consultar las horas de OBR-001.
- **Resultado esperado:** El paso 2 se rechaza. El paso 3 crea una versión nueva enlazada a HS-C. La hoja original conserva sus 3 horas, su firma y sus fotos. OBR-001 suma 4 horas, no 7.
- **Resultado real:** Variante adaptada al conjunto publicado, 12-12-2026, API publicada (backend `e01fbc7`), corrida de Francisco en la obra sintética QA-D6-20261212-01 con el catálogo de prueba: con la corrección en borrador, Gerencia vio cero horas y cero costo de mano de obra. Sin firma nueva el envío falló. Con tres evidencias nuevas y firma, la versión 2 quedó aprobada y aportó 4 h (72.000 CLP); la versión 1 y sus evidencias se conservaron. En CI del PR #61, `sheet-costing-http.test.mjs` comprobó que la corrección sustituye 3 horas por 4. Antes, 11-12-2026, local, backend `cb6b98b`, prueba parcial con el tipo marcador habilitado por un ajuste local: Con HS-C aprobada con 3 horas, `tecnico.demo` abrió una corrección a 4 horas. La corrección no copia fotos ni firma: enviarla sin ellas respondió 400 (`signatureFileId` y `photoFileIds`). Con firma y 3 fotos nuevas se aprobó como versión nueva de la misma hoja. La versión original conservó sus 3 horas, su firma y sus fotos. Los costos de OBR-001 muestran 4 horas para esa hoja, no 7. En pantalla, 12-12-2026, local, backend `998c57c` y frontend `1f8db47`, sobre HS-C (hoja 1 de OBR-001, 3 horas): `tecnico.demo` creó la corrección y registró 4 horas. Mientras estuvo en borrador, la hoja no aportó horas a OBR-001. La corrección no trae fotos ni firma: con tres fotos nuevas y sin firma nueva, la revisión mostró "Agrega y guarda la firma del cliente." con "Enviar hoja" deshabilitado. Con la firma nueva se aprobó como versión 2. En el historial, Gerencia ve la versión 1 con sus 3 horas, sus fotos y su firma, y la hoja aporta a OBR-001 solo las 4 horas de la versión 2, no 3 más 4.
- **Evidencia:** [Captura sin firma nueva](evidence/mvp-v2/CP-46/pantalla-sin-firma.png) · [captura aprobada](evidence/mvp-v2/CP-46/pantalla-aprobada.png) · [versión 1 en Gerencia](evidence/mvp-v2/CP-46/pantalla-gerencia-version-1.png) · [respuestas de la API en pantalla](evidence/mvp-v2/CP-46/api-pantalla.json) · [corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) · [CI del PR #61](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/48998007397/job/150707715496) · [respuestas de la API locales](evidence/mvp-v2/CP-46/api.json)
- **Estado:** Aprobado

### CP-47 · Archivo no permitido o sobre el límite

- **Tarea:** B5 · HU-18
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** Hoja en borrador de OBR-001.
- **Pasos:**
  1. Adjuntar un archivo de texto renombrado con extensión `.jpg`.
  2. Adjuntar una imagen más grande que el límite documentado en B5.
- **Resultado esperado:** Ambos archivos se rechazan antes de completar la operación, con un mensaje claro. La hoja no cuenta esos archivos como evidencia.
- **Resultado real:** 12-12-2026, local, backend `998c57c` y frontend `1f8db47`, en pantalla con el catálogo de prueba, con la hoja 1 de OBR-001 en borrador. En Fotos y archivos de la obra, `tecnico.demo` subió un archivo de texto renombrado `.jpg`: el servidor lo rechazó y la pantalla mostró "El formato no está permitido. Usa JPEG, PNG o WebP…". Una imagen de 14,4 MiB se rechazó en la pantalla antes de subirla, con "Selecciona un JPEG, PNG o WebP con contenido y de hasta 8 MiB." No quedó ningún archivo guardado y la hoja no los contó como evidencia. Antes, 11-12-2026, local, backend `cb6b98b`, por API, subiendo los archivos para OBR-001 sin hoja: el texto renombrado respondió 415 `UNSUPPORTED_MEDIA_TYPE` y una imagen de 9 MiB respondió 413 `PAYLOAD_TOO_LARGE` (el límite es 8 MiB), sin guardar archivos.
- **Evidencia:** [Respuestas de la API en pantalla](evidence/mvp-v2/CP-47/api-pantalla.json) · [captura del texto renombrado](evidence/mvp-v2/CP-47/pantalla-texto-renombrado.png) · [captura de la imagen grande](evidence/mvp-v2/CP-47/pantalla-imagen-grande.png) · [respuestas de la API del 11-12](evidence/mvp-v2/CP-47/api.json)
- **Estado:** Aprobado

### CP-48 · Evidencia ajena por id o enlace

- **Tarea:** B5 · HU-18, HU-38
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** HS-C aprobada. Enlace de una de sus fotos copiado por `tecnico.demo`.
- **Pasos:**
  1. Con `tecnico2.demo`, abrir el enlace copiado.
  2. Con `tecnico2.demo`, pedir la foto cambiando el id del archivo en la petición.
  3. Volver a abrir el enlace sin sesión.
- **Resultado esperado:** Ningún paso entrega la imagen. Los pasos 1 y 2 responden como registro fuera de alcance (404 `NOT_FOUND`). El paso 3 responde 401 `SESSION_REQUIRED`: el contenido exige sesión en cada acceso, así que el enlace no da acceso permanente.
- **Resultado real:** Variante adaptada al conjunto publicado, 12-12-2026, sitio publicado, corrida de Francisco con un segundo Técnico en la obra de ensayo: asignado a la obra, recibió 404 para la hoja del autor, las evidencias de su versión, los metadatos de la foto y su contenido directo. Antes, 11-12-2026, local, backend `cb6b98b`, prueba parcial con el tipo marcador habilitado por un ajuste local: Con una foto de HS-C aprobada, `tecnico.demo`, su autora, consultó los datos de la foto (200). `tecnico2.demo` recibió 404 `NOT_FOUND` al pedir los datos y el contenido de esa foto, y un id inexistente también respondió 404. `consulta.demo` recibió 404. El contenido se pide a la API con sesión; sin sesión respondió 401 `SESSION_REQUIRED`, así que el enlace no da acceso permanente. En pantalla, 12-12-2026, local, backend `998c57c` y frontend `1f8db47`: con `tecnico2.demo` en el navegador, el enlace copiado de una foto de HS-C mostró 404 `NOT_FOUND`, igual que otro id y un id inexistente. Sin sesión, el mismo enlace respondió 401 `SESSION_REQUIRED`.
- **Evidencia:** [Captura del enlace con `tecnico2.demo`](evidence/mvp-v2/CP-48/pantalla-enlace-tecnico2.png) · [respuestas de la API en pantalla](evidence/mvp-v2/CP-48/api-pantalla.json) · [corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7655773695) · [respuestas de la API locales](evidence/mvp-v2/CP-48/api.json)
- **Estado:** Aprobado

### CP-49 · Fallo de subida durante el envío

- **Tarea:** B5, D6 · HU-18
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master` (`SERVICE_SHEET_DEMO_CATALOG=true`). El catálogo real de FYAG sigue pendiente.
- **Precondición:** Hoja de OBR-001 con campos completos, firma y dos fotos subidas.
- **Pasos:**
  1. Activar el modo avión mientras se sube la tercera foto.
  2. Intentar enviar la hoja.
  3. Recuperar la conexión, volver a subir la foto y enviar.
- **Resultado esperado:** En el paso 2 la hoja no se aprueba y queda en borrador. En el paso 3 se aprueba una sola vez con tres evidencias que se pueden abrir.
- **Resultado real:** Variante adaptada, 12-12-2026, local, backend `998c57c` y frontend `1f8db47`, en pantalla con el catálogo de prueba y el navegador al ancho de un teléfono (390 px). El corte se hizo con el modo sin conexión de Chromium, no con modo avión, y un proxy local retuvo la subida 10 s para cortar mientras seguía en curso. La hoja 2 de OBR-001 tenía los campos completos, la firma y dos fotos guardadas. Con la tercera foto en "Subiendo...", se cortó la conexión: la aplicación mostró "Sin conexión a internet" y bloqueó las acciones, así que la hoja no se podía enviar. El servidor alcanzó a guardar esa foto, pero la respuesta no llegó a la pantalla. Al volver la conexión, la pantalla ofreció "Reintentar misma subida" y el reintento devolvió el mismo archivo, sin duplicarlo: la obra siguió con 8 archivos y la auditoría con una sola subida de esa foto. Con dos fotos en la hoja, "Enviar hoja" siguió deshabilitado con "Agrega y guarda al menos tres fotos válidas." y la hoja siguió en borrador. Tras agregar la tercera foto y guardar, un solo envío la aprobó automáticamente con 3 fotos y firma, y Gerencia abrió las cuatro imágenes. Antes, prueba parcial por API, 11-12-2026, local, backend `cb6b98b`, con el tipo de servicio marcador habilitado por un ajuste local: con solo 2 fotos y la firma, el envío respondió 400 `VALIDATION_FAILED` en `photoFileIds` y la hoja siguió en borrador; con la tercera foto, el nuevo envío respondió 200 con una sola aprobación. Pendiente aparte: repetir el corte con modo avión en un teléfono real.
- **Evidencia:** [Respuestas de la API en pantalla](evidence/mvp-v2/CP-49/api-pantalla.json) · [captura subiendo](evidence/mvp-v2/CP-49/pantalla-subiendo.png) · [captura sin conexión](evidence/mvp-v2/CP-49/pantalla-sin-conexion.png) · [captura para reintentar](evidence/mvp-v2/CP-49/pantalla-reintentar.png) · [captura con dos fotos](evidence/mvp-v2/CP-49/pantalla-envio-dos-fotos.png) · [captura aprobada](evidence/mvp-v2/CP-49/pantalla-aprobada.png) · [respuestas de la API del 11-12](evidence/mvp-v2/CP-49/api.json) · [catálogo sin tipos habilitados](evidence/mvp-v2/catalogo-hojas/api.json)
- **Estado:** Aprobado

### E. Cobros y pagos

### CP-50 · Abono parcial a una cuenta por cobrar

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Ejecutable desde el 12-12-2026: D10 se integró en `master` ([backend #68](https://github.com/PDePanchito/proyecto_integrado_backend/pull/68)) y en `main` ([frontend #90](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/90)) después de la ronda del 11-12.
- **Precondición:** CXC-01 cargado por 100.000, sin abonos. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Registrar ABO-01 por 30.000 con referencia TRANSF-DEMO-11.
  2. Abrir el historial de CXC-01.
- **Resultado esperado:** El saldo de CXC-01 queda en 70.000. El historial muestra fecha, monto, referencia y `finanzas.demo`.
- **Resultado real:** 12-12-2026, local, backend `afbf4c7` y frontend `af5701c`. CXC-01 a CXC-03 y ABO-02 se cargaron por API ([escenario](evidence/mvp-v2/escenario-d10/api.json)). Con `finanzas.demo`, ABO-01 se registró en Cobros por 30.000 con TRANSF-DEMO-11. CXC-01 quedó con saldo 70.000. El historial muestra la fecha, el monto, la referencia y el responsable (la pantalla muestra el nombre de `finanzas.demo`).
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-50/api.json) · [captura del historial](evidence/mvp-v2/CP-50/pantalla-abono-historial.png)
- **Estado:** Aprobado

### CP-51 · Doble envío del abono

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Ejecutable desde el 12-12-2026: D10 se integró en `master` ([backend #68](https://github.com/PDePanchito/proyecto_integrado_backend/pull/68)) y en `main` ([frontend #90](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/90)) después de la ronda del 11-12.
- **Precondición:** CP-50 ejecutado.
- **Pasos:**
  1. Reenviar la misma petición de ABO-01 desde la pestaña de red.
  2. Consultar CXC-01.
- **Resultado esperado:** El saldo sigue en 70.000 y el historial tiene un solo abono de 30.000.
- **Resultado real:** 12-12-2026, local, mismos commits. La petición de ABO-01 que envió la pantalla se reenvió dos veces desde el navegador, con la misma clave de idempotencia y el mismo cuerpo. Las dos respuestas fueron 201 con el recibo original (mismo abono, saldo 70.000). Después de recargar, CXC-01 sigue con saldo 70.000 y un solo abono de 30.000.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-51/api.json) · [captura tras recargar](evidence/mvp-v2/CP-51/pantalla-tras-reenvio-y-recarga.png)
- **Estado:** Aprobado

### CP-52 · Abono con monto no válido

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Ejecutable desde el 12-12-2026: D10 se integró en `master` ([backend #68](https://github.com/PDePanchito/proyecto_integrado_backend/pull/68)) y en `main` ([frontend #90](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/90)) después de la ronda del 11-12.
- **Precondición:** CXC-01 con saldo 70.000.
- **Pasos:**
  1. Registrar un abono de 0 a CXC-01.
  2. Registrar un abono de -5.000, también llamando directamente la API.
- **Resultado esperado:** Ambos abonos se rechazan con un error de validación del monto. El saldo sigue en 70.000.
- **Resultado real:** 12-12-2026, local, mismos commits. En Cobros, el formulario marca 0 y -5000 como inválidos y no los envía. Por API, los montos `"0"`, `"0.00"`, `"-5000"`, `"-5000.00"` y el número -5000 respondieron 400 `VALIDATION_FAILED` en `amount`. El saldo siguió en 70.000 con un solo abono.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-52/api.json) · [captura con 0](evidence/mvp-v2/CP-52/pantalla-monto-cero.png) · [captura con -5000](evidence/mvp-v2/CP-52/pantalla-monto-negativo.png)
- **Estado:** Aprobado

### CP-53 · Cálculo de vencimientos

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Ejecutable desde el 12-12-2026: D10 se integró en `master` ([backend #68](https://github.com/PDePanchito/proyecto_integrado_backend/pull/68)) y en `main` ([frontend #90](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/90)) después de la ronda del 11-12.
- **Precondición:** CXC-01, CXC-02 y CXC-03 cargados con sus abonos. Ejecutar entre el 26-11-2026 y el 19-12-2026.
- **Pasos:**
  1. Abrir la vista de documentos pendientes y vencidos.
- **Resultado esperado:** CXC-01 aparece vencido con saldo 70.000. CXC-02 aparece pendiente y no vencido con saldo 50.000. CXC-03 aparece pagado y no vencido.
- **Resultado real:** 12-12-2026, local, mismos commits. En Cobros, CXC-01 aparece Vencido con saldo 70.000, CXC-02 Pendiente con 50.000 y CXC-03 Pagado con 0. El filtro Vencido muestra solo CXC-01. La API devuelve los mismos estados.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-53/api.json) · [captura de la lista](evidence/mvp-v2/CP-53/pantalla-documentos.png) · [captura del filtro Vencido](evidence/mvp-v2/CP-53/pantalla-vencidos.png)
- **Estado:** Aprobado

### CP-54 · Pago parcial a proveedor

- **Tarea:** D11
- **Disponibilidad:** Ejecutable desde el 13-12-2026: D11 se integró en `master` ([backend #72](https://github.com/PDePanchito/proyecto_integrado_backend/pull/72)) y en `main` ([frontend #96](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/96)).
- **Precondición:** CXP-01 cargado por 80.000, sin pagos. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Registrar PAG-01 por 20.000 con referencia TRANSF-DEMO-21.
  2. Abrir el historial de CXP-01.
- **Resultado esperado:** El saldo de CXP-01 queda en 60.000. El historial muestra fecha, monto, referencia y `finanzas.demo`.
- **Resultado real:** 13-12-2026, local, backend `2044f38` y frontend `c7e9cf7`, sobre su propia copia de la base. Las compras M01 a M03, CXC-01 y CXP-02 se cargaron por API ([escenario](evidence/mvp-v2/escenario-d11/api.json)). Con `finanzas.demo`, CXP-01 se registró en Pagos a proveedores (FAC-DEMO-2001 de PRV-02 por 80.000, vence el 20-12-2026) y luego PAG-01 por 20.000 con TRANSF-DEMO-21. CXP-01 quedó con saldo 60.000. El historial muestra la fecha, el monto, la referencia y el responsable (la pantalla muestra el nombre de `finanzas.demo` y la API, el usuario). Variante del 13-12-2026 en el sitio publicado, mismos commits: el sitio no tenía cuentas por pagar y la única compra recibida era QA-D4-20261212-01, de Cobres y Aislantes Demo Ltda. Con `finanzas.demo` se registró en pantalla esa factura por 80.000, con vencimiento el 20-12-2026, y luego un pago de 20.000 con TRANSF-QA-D11-21. El saldo quedó en 60.000 y el historial muestra la fecha, el monto, la referencia y el responsable.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-54/api.json) · [captura de la factura registrada](evidence/mvp-v2/CP-54/pantalla-factura-registrada.png) · [captura del pago](evidence/mvp-v2/CP-54/pantalla-pago-formulario.png) · [captura del historial](evidence/mvp-v2/CP-54/pantalla-pago-historial.png) · variante publicada: [respuestas de la API](evidence/mvp-v2/CP-54/publicado-api.json), [lista sin facturas](evidence/mvp-v2/CP-54/publicado-pantalla-lista-vacia.png), [factura registrada](evidence/mvp-v2/CP-54/publicado-pantalla-factura-registrada.png), [pago](evidence/mvp-v2/CP-54/publicado-pantalla-pago-formulario.png), [historial](evidence/mvp-v2/CP-54/publicado-pantalla-pago-historial.png)
- **Estado:** Aprobado

### CP-55 · Doble envío del pago

- **Tarea:** D11
- **Disponibilidad:** Ejecutable desde el 13-12-2026: D11 se integró en `master` ([backend #72](https://github.com/PDePanchito/proyecto_integrado_backend/pull/72)) y en `main` ([frontend #96](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/96)).
- **Precondición:** CP-54 ejecutado.
- **Pasos:**
  1. Reenviar la misma petición de PAG-01 desde la pestaña de red.
  2. Consultar CXP-01.
- **Resultado esperado:** El saldo sigue en 60.000 y el historial tiene un solo pago de 20.000.
- **Resultado real:** 13-12-2026, local, mismos commits. La petición de PAG-01 que envió la pantalla se reenvió desde el navegador, con la misma clave de idempotencia y el mismo cuerpo. La respuesta fue 201 con el recibo original (mismo pago, saldo 60.000). Después de recargar, CXP-01 sigue con saldo 60.000 y un solo pago de 20.000. Variante del 13-12-2026 en el sitio publicado: el reenvío del pago de CP-54 con la misma clave respondió 201 con el mismo pago. Después de recargar, la factura sigue con saldo 60.000 y un solo pago de 20.000.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-55/api.json) · [captura tras recargar](evidence/mvp-v2/CP-55/pantalla-tras-reenvio-y-recarga.png) · variante publicada: [respuestas de la API](evidence/mvp-v2/CP-55/publicado-api.json), [captura tras recargar](evidence/mvp-v2/CP-55/publicado-pantalla-tras-reenvio-y-recarga.png)
- **Estado:** Aprobado

### CP-56 · Pago no válido o con referencia inexistente

- **Tarea:** D11
- **Disponibilidad:** Ejecutable desde el 13-12-2026: D11 se integró en `master` ([backend #72](https://github.com/PDePanchito/proyecto_integrado_backend/pull/72)) y en `main` ([frontend #96](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/96)).
- **Precondición:** CXP-01 con saldo 60.000.
- **Pasos:**
  1. Registrar un pago de -20.000 a CXP-01.
  2. Registrar un pago de 20.000 contra el documento FAC-DEMO-9999, llamando directamente la API.
  3. Consultar CXP-01.
- **Resultado esperado:** Ambos pagos se rechazan y no se guarda nada. CXP-01 sigue en 60.000.
- **Resultado real:** 13-12-2026, local, mismos commits. En Pagos a proveedores, el formulario marca -20000 como inválido y no lo envía. Por API, el pago de -20.000 a CXP-01 respondió 400 `VALIDATION_FAILED`. FAC-DEMO-9999 no existe: el pago de 20.000 a un documento inexistente respondió 404 `NOT_FOUND`, y registrar FAC-DEMO-9999 como cuenta por pagar también respondió 404 `NOT_FOUND`, porque no tiene recepción de compra. CXP-01 siguió con saldo 60.000 y un solo pago, y no se creó ningún documento. Variante del 13-12-2026 en el sitio publicado, por API: el pago a un documento inexistente y el registro de FAC-DEMO-9999 respondieron 404 `NOT_FOUND` y no crearon documentos. Después de CP-54, el pago de -20.000 a QA-D4-20261212-01 respondió 400 `VALIDATION_FAILED`, y la factura siguió con saldo 60.000 y un solo pago.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-56/api.json) · [captura con -20000](evidence/mvp-v2/CP-56/pantalla-monto-negativo.png) · [variante publicada](evidence/mvp-v2/CP-56/publicado-api.json)
- **Estado:** Aprobado

### F. Auditoría

### CP-57 · Una salida queda en la auditoría

- **Tarea:** D15 · HU-40
- **Disponibilidad:** Ejecutable con la API de `master`, el frontend de `main` y el escenario base cargado.
- **Precondición:** M04 ejecutado. Sesión de `gerencia.demo`.
- **Pasos:**
  1. Filtrar la auditoría por la fecha de M04 y la acción de salida de inventario.
  2. Abrir el evento.
- **Resultado esperado:** Aparece un evento de M04 con autor `bodega.demo`, fecha y referencia a OBR-001 y ART-001. El evento no contiene contraseñas, JWT ni cookies.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b` y frontend `c674a23`. Con `gerencia.demo`, la auditoría filtrada por salidas de inventario muestra el evento de M04 con autor `bodega.demo`, fecha y referencias a la bodega, OBR-001 y ART-001. El evento no trae contraseñas, JWT, cookies, cantidades ni costos. Su fecha es la del registro (11-12-2026), no la fecha de negocio de M04, porque el escenario se cargó con fechas pasadas.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-57/api.json) · [captura de la auditoría](evidence/mvp-v2/CP-57/auditoria-lista.png)
- **Estado:** Aprobado

### CP-58 · Aprobación automática con actor Sistema

- **Tarea:** D15, D6 · HU-40
- **Disponibilidad:** Ejecutable con el catálogo de prueba de `master`. Los nombres de los eventos de hojas ya están en la auditoría de `main`.
- **Precondición:** CP-43 ejecutado. Sesión de `gerencia.demo`.
- **Pasos:**
  1. Buscar en la auditoría la aprobación de HS-C y la salida M04.
- **Resultado esperado:** La aprobación de HS-C aparece con actor "Sistema". M04 aparece con actor `bodega.demo`. Ambos se distinguen en la pantalla.
- **Resultado real:** 12-12-2026, local, backend `998c57c` y frontend `1f8db47`, en pantalla después de CP-43. Con `gerencia.demo`, la Auditoría filtrada por Hojas de servicio muestra la aprobación de HS-C (hoja N.º 1 de OBR-001, versión 1) con responsable "Sistema · Proceso automático" y origen "Automática al enviar la hoja", separada del envío de Técnica de prueba. Filtrada por Inventario, M04 (MOV-4, salida a OBR-001 de ART-001) aparece con responsable Encargado Bodega Demo, el nombre visible de `bodega.demo`. Antes, prueba parcial por API, 11-12-2026, local, backend `cb6b98b`, con el tipo de servicio marcador habilitado por un ajuste local. Tras aprobar HS-C, `gerencia.demo` consultó la auditoría filtrada por `service_sheet.approve`: un evento con actor Sistema (`kind: system`), módulo de hojas de servicio y la hoja y OBR-001 como referencias, sin contraseñas, JWT ni cookies. M04 con actor `bodega.demo` ya está verificado en CP-57. En la [corrida publicada de Francisco](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) del 12-12-2026, Gerencia encontró por API los dos envíos vinculados con sus aprobaciones del Sistema y el evento de corrección.
- **Evidencia:** [Respuestas de la API en pantalla](evidence/mvp-v2/CP-58/api-pantalla.json) · [captura de la aprobación](evidence/mvp-v2/CP-58/pantalla-auditoria-hoja.png) · [captura de M04](evidence/mvp-v2/CP-58/pantalla-auditoria-m04.png) · [respuestas de la API del 11-12](evidence/mvp-v2/CP-58/api.json) · [catálogo sin tipos habilitados](evidence/mvp-v2/catalogo-hojas/api.json)
- **Estado:** Aprobado

### CP-59 · Rol sin permiso no consulta la auditoría

- **Tarea:** D15 · HU-40
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Sesión de `tecnico.demo`. Supone que D15 no autoriza a Técnico a consultar la auditoría.
- **Pasos:**
  1. Llamar directamente la consulta de auditoría.
- **Resultado esperado:** Responde 403 `FORBIDDEN` sin eventos.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. Con `tecnico.demo`, la consulta directa de auditoría respondió 403 `FORBIDDEN` sin eventos. La lista de actores de auditoría también respondió 403. Variante del 12-12-2026 en el sitio publicado (Francisco): el segundo Técnico recibió 403 en el listado de bloqueos de Gerencia, que usa la misma consulta de auditoría.
- **Evidencia:** [Respuestas de la API](evidence/mvp-v2/CP-59/api.json) · [variante publicada](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7655773695)
- **Estado:** Aprobado

### CP-60 · Gerencia reactiva sin restaurar sesiones

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** CP-04 completado; conservar la cookie anterior de `consulta2.demo` y una sesión de `gerencia.demo`. Usar Origin exacto, `X-Omega-Request: 1`, sin cuerpo ni query.
- **Pasos:**
  1. Intentar `POST /api/auth/accounts/ID/reactivate` con cada uno de los seis roles; repetir con Gerencia.
  2. Consultar sesión con la cookie antigua de `consulta2.demo`.
  3. Iniciar sesión de nuevo con `consulta2.demo` y volver a probar ambas cookies.
  4. Intentar reactivar sin sesión y con Gerencia usando un ID inválido o inexistente.
- **Resultado esperado:** Solo Gerencia recibe 204 (incluido el reintento); los otros cinco roles reciben 403. Hay una sola fila `reactivated` con IDs internos de actor/destino; las denegaciones guardan `denied` sin destino. La cookie anterior sigue dando 401; el nuevo login crea otra sesión y permite acceso. No se reinician los intentos fallidos ni un bloqueo temporal vigente. Sin sesión: 401; ID inválido o inexistente con Gerencia: 404.
- **Resultado real:** 11-12-2026, local, backend `cb6b98b`, por API. En la misma corrida, Gerencia dio de baja a `consulta2.demo` (como en CP-04) cuando tenía 2 intentos fallidos. Al reactivarla, `finanzas.demo`, `bodega.demo`, `supervisor.demo`, `tecnico2.demo` y `consulta.demo` recibieron 403, y `gerencia.demo` recibió 204, también en el reintento. `account_deactivation_events` guardó una sola fila `reactivated` (actor 1, destino 10) y las denegaciones como `denied` sin destino. La cookie anterior siguió en 401 `SESSION_REQUIRED`; el nuevo inicio de sesión respondió 200 y la cookie anterior volvió a dar 401. Los 2 intentos fallidos se conservaron. Con un bloqueo temporal vigente, la baja y la reactivación no cambiaron su hora de término y la frase correcta siguió respondiendo 401. Sin sesión: 401. Con Gerencia, los ID `abc` y 99999: 404.
- **Evidencia:** [Respuestas de la API, filas de auditoría y estado de la cuenta](evidence/mvp-v2/CP-60/api.json)
- **Estado:** Aprobado

## Registro de ejecución

Durante V2, al ejecutar un caso:

1. Completar **Resultado real** con lo observado, la fecha, el entorno (local o Render) y el commit probado.
2. Completar **Evidencia** con el enlace a la captura, grabación o respuesta HTTP. Ocultar cookies y frases de prueba.
3. Cambiar **Estado** a `Aprobado`, `Fallido` (con el enlace al issue del error), `Bloqueado` (indicando qué falta y quién lo resuelve) o dejar `No ejecutado`.
4. Actualizar la misma columna en el índice.

`yarn test` falla si un caso `Aprobado` o `Fallido` sigue con el resultado real o la evidencia pendiente, si un caso `Fallido` no enlaza su issue, si un caso `Bloqueado` no indica qué falta o si el índice no coincide con el caso.

### Ronda V2 · 11 al 13-12-2026

- **Ronda local del 11-12:** sin Render. Backend `master` en `cb6b98b`, con Node 26, PostgreSQL 18 y MongoDB 8 en Docker. Frontend `main` en `c674a23`; CP-15 y CP-18 corrieron con `bec7a81`, que solo agrega los borradores de hojas de servicio, y CP-16 con la rama del [PR #40 del frontend](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/40). Navegador Chromium controlado por agent-browser 0.37. El backend guardó los archivos en su almacenamiento falso (`FILES_STORAGE=fake`), no en R2.
- **Datos:** el dataset de este documento, cargado una vez en una base plantilla. Cada grupo de casos corrió sobre su propia copia de PostgreSQL y su propia base de auditoría en MongoDB, así que ningún caso cambió los datos de otro.
- **Evidencia agregada el 12-12:** corridas publicadas por Francisco en el sitio y la API publicados, y en CI. CP-09 se aprobó con su espera natural de 1.810 s en el sitio ([backend #11](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7656989778)). CP-41, CP-42, CP-44 y CP-46 se aprobaron por API con el catálogo de prueba ([backend #40](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482)) y CP-48 con un segundo Técnico en el sitio. CP-01, CP-04, CP-10, CP-36 a CP-40 y CP-59 suman variantes con su enlace. En cada caso, lo que falta probar en pantalla o en un dispositivo físico queda anotado como pendiente aparte.
- **Hojas de servicio:** el 11-12 CP-41 a CP-44, CP-46, CP-48, CP-49 y CP-58 se probaron por API con el tipo de servicio marcador habilitado mediante un ajuste local. Desde el 12-12, `master` trae un catálogo de prueba que se activa con `SERVICE_SHEET_DEMO_CATALOG=true`; sin él, la API no permite crear una hoja ([evidencia del 11-12](evidence/mvp-v2/catalogo-hojas/api.json)). El catálogo real de FYAG sigue pendiente.
- **Cobros (D10), 12-12:** CP-50 a CP-53 corrieron en local con backend `afbf4c7` y frontend `af5701c`, sobre su propia copia de la base. Antes, Francisco había probado en CI, por API, un abono parcial, el pago del saldo y sus reintentos ([backend #16](https://github.com/PDePanchito/proyecto_integrado_backend/issues/16#issuecomment-7657507598)).
- **Órdenes de compra (D9), 12-12:** CP-21 corrió en local con backend `998c57c` y frontend `9e9d7d1`, ya con D9 integrado, sobre su propia copia de la base.
- **Hojas de servicio en pantalla, 12-12:** CP-43, CP-47, CP-49 y CP-58 corrieron en local con backend `998c57c` y frontend `1f8db47`, con el catálogo de prueba y sobre su propia copia de la base. La Técnica usó el navegador al ancho de un teléfono (390 px). En CP-49 la conexión se cortó con el modo sin conexión del navegador; el modo avión en un teléfono real queda pendiente aparte. En la misma copia se completaron en pantalla los pendientes aparte de CP-41, CP-42, CP-44, CP-46 y CP-48.
- **Cuentas por pagar (D11), 13-12:** CP-14 y CP-54 a CP-56 corrieron en local con backend `2044f38` y frontend `c7e9cf7`, sobre su propia copia de la base. El mismo día se repitieron en el sitio publicado, que pidió [frontend #26](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/26#issuecomment-7665605425), con la compra de ensayo QA-D4-20261212-01 como factura.
- **Resultado:** de 60 casos, 59 aprobados, 1 bloqueado y ninguno sin ejecutar ni fallido.
- **Evidencia:** [`evidence/mvp-v2/`](evidence/mvp-v2/), una carpeta por caso de la ronda local, más los enlaces a las corridas publicadas. Las respuestas HTTP se guardaron sin cookies ni frases de prueba y las capturas muestran solo datos ficticios.
- **Controles de sesión pendientes fuera de los 60 casos:** la desactivación entre dispositivos físicos, el vencimiento absoluto natural de ocho horas y el aviso de bloqueo con una cuenta aislada, sin usar las cuentas de la presentación ([backend #20](https://github.com/PDePanchito/proyecto_integrado_backend/issues/20#issuecomment-7657532718)).
- **Bloqueado:**
  - Teléfono real: el paso 3 de CP-33, con el permiso de cámara denegado, lo completa Moisés.
