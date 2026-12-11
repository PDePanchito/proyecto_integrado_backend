# MVP-V1 · Datos ficticios y casos de prueba

Responsable: Moisés Castillo. Revisión: Francisco. Tarea: [MVP-V1 (backend #19)](https://github.com/PDePanchito/proyecto_integrado_backend/issues/19).

**Estado: casos diseñados, ninguno ejecutado.** Este documento prepara datos y pasos para probar el MVP. No demuestra que una función exista ni que funcione. La ejecución real, con fecha, entorno y evidencia, corresponde a [MVP-V2 (backend #20)](https://github.com/PDePanchito/proyecto_integrado_backend/issues/20).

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

Disponibilidad indica si la función ya existe en `master`. Un caso "Ejecutable" todavía no está probado. Un caso "Bloqueado" espera la tarea indicada.

| ID | Caso | Tarea | Disponibilidad | Estado |
| --- | --- | --- | --- | --- |
| CP-01 | Inicio de sesión válido y recarga | B3 | Ejecutable | No ejecutado |
| CP-02 | Credenciales inválidas con mensaje genérico | B3 | Ejecutable | No ejecutado |
| CP-03 | Bloqueo temporal en el sexto intento | B3 | Ejecutable | No ejecutado |
| CP-04 | Una cuenta desactivada pierde su sesión | B3 | Ejecutable | No ejecutado |
| CP-05 | Bodega y Técnico no desactivan cuentas | B3 | Ejecutable | No ejecutado |
| CP-06 | Finanzas no desactiva Gerencia ni su propia cuenta | B3 | Ejecutable | No ejecutado |
| CP-07 | Se conserva la última cuenta activa de Gerencia | B3 | Ejecutable | No ejecutado |
| CP-08 | Mutación sin cabecera de origen | B3 | Ejecutable | No ejecutado |
| CP-09 | Cierre por inactividad | B3 | Ejecutable | No ejecutado |
| CP-10 | Técnico no abre una obra ajena cambiando el id | D3 | Bloqueado | No ejecutado |
| CP-11 | Supervisor solo ve las obras que supervisa | D3 | Bloqueado | No ejecutado |
| CP-12 | Consulta no puede modificar datos | B4, D4 | Bloqueado | No ejecutado |
| CP-13 | Bodega no recibe costos ni datos bancarios | D1, D2 | Bloqueado | No ejecutado |
| CP-14 | Técnico y Bodega no acceden a cobros ni pagos | D10, D11 | Bloqueado | No ejecutado |
| CP-15 | RUT equivalente no crea un segundo cliente | B4 | Bloqueado | No ejecutado |
| CP-16 | RUT con dígito verificador inválido | B4, D1 | Bloqueado | No ejecutado |
| CP-17 | Un mismo RUT como cliente y proveedor | B4, D1 | Bloqueado | No ejecutado |
| CP-18 | Código de artículo duplicado | D2 | Bloqueado | No ejecutado |
| CP-19 | Umbrales de stock inválidos | D2 | Bloqueado | No ejecutado |
| CP-20 | El artículo no permite editar existencias | D2 | Bloqueado | No ejecutado |
| CP-21 | Orden de compra con total calculado y sin cambio de stock | D9 | Bloqueado | No ejecutado |
| CP-22 | Ingresos con documento de proveedor | D4 | Bloqueado | No ejecutado |
| CP-23 | Salida de 2 a obra deja 22 | D4 | Bloqueado | No ejecutado |
| CP-24 | Doble envío de la salida | D4 | Bloqueado | No ejecutado |
| CP-25 | Devolución válida | D4 | Bloqueado | No ejecutado |
| CP-26 | Devolución excesiva | D4 | Bloqueado | No ejecutado |
| CP-27 | Salida mayor al stock | D4 | Bloqueado | No ejecutado |
| CP-28 | Devolución desde una obra sin entregas | D4 | Bloqueado | No ejecutado |
| CP-29 | Salida a obra finalizada | D4, D12 | Bloqueado | No ejecutado |
| CP-30 | Cantidades no válidas | D4 | Bloqueado | No ejecutado |
| CP-31 | Merma con y sin motivo | D4 | Bloqueado | No ejecutado |
| CP-32 | Alertas de stock bajo y crítico | D7, D4 | Bloqueado | No ejecutado |
| CP-33 | Código desconocido y cámara denegada | D7 | Bloqueado | No ejecutado |
| CP-34 | Un fallo no deja el stock a medias | D4 | Bloqueado | No ejecutado |
| CP-35 | Un movimiento confirmado no se edita ni borra | D4 | Bloqueado | No ejecutado |
| CP-36 | Bodega solicita una reversa pero no la autoriza | D5 | Bloqueado | No ejecutado |
| CP-37 | Gerencia autoriza una sola reversa | D5 | Bloqueado | No ejecutado |
| CP-38 | Rechazo de reversa | D5 | Bloqueado | No ejecutado |
| CP-39 | Conteo físico con diferencia | D5 | Bloqueado | No ejecutado |
| CP-40 | Costo neto de materiales de la obra | D12 | Bloqueado | No ejecutado |
| CP-41 | Hoja con dos fotos | D6, B5 | Bloqueado | No ejecutado |
| CP-42 | Hoja sin firma | D6 | Bloqueado | No ejecutado |
| CP-43 | Hoja completa con aprobación automática | D6, B5 | Bloqueado | No ejecutado |
| CP-44 | Doble envío de la hoja | D6 | Bloqueado | No ejecutado |
| CP-45 | Hoja en obra ajena o finalizada | D6 | Bloqueado | No ejecutado |
| CP-46 | Corrección de hoja con nueva versión | D6, D12 | Bloqueado | No ejecutado |
| CP-47 | Archivo no permitido o sobre el límite | B5 | Bloqueado | No ejecutado |
| CP-48 | Evidencia ajena por id o enlace | B5 | Bloqueado | No ejecutado |
| CP-49 | Fallo de subida durante el envío | B5, D6 | Bloqueado | No ejecutado |
| CP-50 | Abono parcial a una cuenta por cobrar | D10 | Bloqueado | No ejecutado |
| CP-51 | Doble envío del abono | D10 | Bloqueado | No ejecutado |
| CP-52 | Abono con monto no válido | D10 | Bloqueado | No ejecutado |
| CP-53 | Cálculo de vencimientos | D10 | Bloqueado | No ejecutado |
| CP-54 | Pago parcial a proveedor | D11 | Bloqueado | No ejecutado |
| CP-55 | Doble envío del pago | D11 | Bloqueado | No ejecutado |
| CP-56 | Pago no válido o con referencia inexistente | D11 | Bloqueado | No ejecutado |
| CP-57 | Una salida queda en la auditoría | D15 | Bloqueado | No ejecutado |
| CP-58 | Aprobación automática con actor Sistema | D15, D6 | Bloqueado | No ejecutado |
| CP-59 | Rol sin permiso no consulta la auditoría | D15 | Bloqueado | No ejecutado |
| CP-60 | Gerencia reactiva sin restaurar sesiones | B3 | Ejecutable | No ejecutado |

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
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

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
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-03 · Bloqueo temporal en el sexto intento

- **Tarea:** B3 · HU-37
- **Disponibilidad:** Ejecutable con la API. El aviso se puede verificar con Gerencia cuando el despliegue incluye la auditoría de acceso. La notificación visual requiere integración de frontend.
- **Precondición:** `consulta.demo` sin intentos fallidos recientes. Reloj a mano. Deja la cuenta bloqueada 15 minutos.
- **Pasos:**
  1. Intentar cinco veces con `consulta.demo` y una frase incorrecta.
  2. Hacer el sexto intento con la frase correcta. Anotar la hora.
  3. Antes de 15 minutos, intentar otra vez con la frase correcta.
  4. Cuando pasen 15 minutos desde el sexto intento, intentar con la frase correcta.
  5. Como Gerencia, consultar `/api/audit/events?module=auth&action=auth.account_locked` para la ventana del ensayo. Repetir la consulta con otro rol.
- **Resultado esperado:** Los pasos 1 a 3 responden 401 con el mismo cuerpo de CP-02, incluido el sexto intento con la frase correcta. El bloqueo vence a los 15 minutos contados desde el sexto intento. El paso 4 responde 200 e inicia sesión. Gerencia ve un solo aviso para esa cuenta y el otro rol recibe 403.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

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
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-05 · Bodega y Técnico no desactivan cuentas

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos recién cargados. Id de `tecnico2.demo` obtenido de la base de prueba.
- **Pasos:**
  1. Con sesión de `bodega.demo`, llamar `POST /api/auth/accounts/ID/deactivate` con el id de `tecnico2.demo`.
  2. Repetir con sesión de `tecnico.demo`.
  3. Iniciar sesión con `tecnico2.demo`.
- **Resultado esperado:** Los pasos 1 y 2 responden 403 `FORBIDDEN`. El paso 3 inicia sesión porque la cuenta sigue activa.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-06 · Finanzas no desactiva Gerencia ni su propia cuenta

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Datos recién cargados. Id de `gerencia2.demo` y de `finanzas.demo`.
- **Pasos:**
  1. Con sesión de `finanzas.demo`, llamar `POST /api/auth/accounts/ID/deactivate` con el id de `gerencia2.demo`.
  2. Repetir con el id de `finanzas.demo`.
  3. Consultar `GET /api/auth/session` con la sesión de `finanzas.demo`.
- **Resultado esperado:** Los pasos 1 y 2 responden 404 `NOT_FOUND`. El paso 3 responde 200: ambas cuentas siguen activas.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-07 · Se conserva la última cuenta activa de Gerencia

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API de `master`. Recargar los datos después.
- **Precondición:** Datos recién cargados. Sesión de `gerencia.demo`. Id de `gerencia.demo` y de `gerencia2.demo`.
- **Pasos:**
  1. Llamar `POST /api/auth/accounts/ID/deactivate` con el id de `gerencia2.demo`.
  2. Llamar la misma operación con el id de `gerencia.demo`.
  3. Consultar `GET /api/auth/session`.
- **Resultado esperado:** El paso 1 responde 204. El paso 2 responde 409 `LAST_ACTIVE_MANAGER`. El paso 3 responde 200: `gerencia.demo` sigue activa y con sesión.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-08 · Mutación sin cabecera de origen

- **Tarea:** B3
- **Disponibilidad:** Ejecutable con la API de `master`.
- **Precondición:** Sesión de `gerencia.demo`. Entre los pasos usar solo la consola: un clic o una tecla en la página registra actividad y cambia `idleExpiresAt`.
- **Pasos:**
  1. Consultar `GET /api/auth/session` y anotar `idleExpiresAt`.
  2. Llamar `POST /api/auth/session/activity` sin la cabecera `X-Omega-Request`.
  3. Consultar otra vez `GET /api/auth/session`.
- **Resultado esperado:** El paso 2 responde 403 `REQUEST_ORIGIN_REJECTED`. `idleExpiresAt` del paso 3 es igual al del paso 1.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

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
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-10 · Técnico no abre una obra ajena cambiando el id

- **Tarea:** D3 · HU-13, HU-38
- **Disponibilidad:** Bloqueado: falta D3.
- **Precondición:** Datos cargados. Sesión de `tecnico.demo`.
- **Pasos:**
  1. Abrir la lista de obras.
  2. Abrir OBR-001 y anotar su id en la dirección o en la petición.
  3. Cambiar ese id por el de OBR-002 en la dirección y repetir la petición desde la consola.
- **Resultado esperado:** La lista muestra solo OBR-001 y OBR-003. El paso 3 responde 404 `NOT_FOUND` y no muestra datos de OBR-002.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-11 · Supervisor solo ve las obras que supervisa

- **Tarea:** D3 · HU-13, HU-38
- **Disponibilidad:** Bloqueado: falta D3.
- **Precondición:** Datos cargados. Sesión de `supervisor2.demo`.
- **Pasos:**
  1. Abrir la lista de obras.
  2. Pedir directamente el detalle de OBR-001 por su id.
- **Resultado esperado:** La lista muestra solo OBR-002. El paso 2 responde 404 `NOT_FOUND`.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-12 · Consulta no puede modificar datos

- **Tarea:** B4, D4 · HU-38
- **Disponibilidad:** Bloqueado: faltan B4 y D4.
- **Precondición:** Datos cargados y escenario base hasta M03. Sesión de `consulta.demo`.
- **Pasos:**
  1. Llamar directamente la operación de crear cliente con razón social "Cliente Consulta Demo" y RUT 22.222.222-2.
  2. Llamar directamente la operación de salida de 1 ART-001 a OBR-001.
  3. Consultar la lista de clientes y el stock de ART-001 con `gerencia.demo`.
- **Resultado esperado:** Los pasos 1 y 2 responden 403 `FORBIDDEN`. No aparece el cliente nuevo y ART-001 sigue en 24.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-13 · Bodega no recibe costos ni datos bancarios

- **Tarea:** D1, D2
- **Disponibilidad:** Bloqueado: faltan D1 y D2.
- **Precondición:** Datos cargados. Sesión de `bodega.demo`. Supone que D1 no autoriza a Bodega a ver datos bancarios.
- **Pasos:**
  1. Abrir el detalle de ART-001 y revisar la respuesta de la API en la pestaña de red.
  2. Abrir el detalle de PRV-01 y revisar la respuesta de la API.
- **Resultado esperado:** La respuesta de ART-001 no contiene el costo 85.000 ni precios. La respuesta de PRV-01 no contiene la cuenta bancaria `DEMO-0000-0001`. No basta con que la pantalla los oculte.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-14 · Técnico y Bodega no acceden a cobros ni pagos

- **Tarea:** D10, D11
- **Disponibilidad:** Bloqueado: faltan D10 y D11.
- **Precondición:** CXC-01 y CXP-01 cargados.
- **Pasos:**
  1. Con `tecnico.demo`, pedir directamente el detalle de CXC-01.
  2. Con `bodega.demo`, pedir directamente la lista de cuentas por pagar y el detalle de CXP-01.
- **Resultado esperado:** Todas las peticiones responden 403 `FORBIDDEN` y no incluyen montos ni saldos.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### B. Clientes, proveedores y artículos

### CP-15 · RUT equivalente no crea un segundo cliente

- **Tarea:** B4 · HU-01, HU-03
- **Disponibilidad:** Bloqueado: falta B4.
- **Precondición:** CLI-01 cargado con RUT 77.777.777-7. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Crear un cliente con RUT `77777777-7` y razón social "Duplicado Demo".
  2. Recargar la lista de clientes.
- **Resultado esperado:** La API rechaza el alta por RUT duplicado y la pantalla lo explica junto al campo RUT, sin borrar lo escrito. La lista mantiene un solo cliente con ese RUT (CLI-01).
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-16 · RUT con dígito verificador inválido

- **Tarea:** B4, D1 · HU-01, HU-02
- **Disponibilidad:** Bloqueado: faltan B4 y D1.
- **Precondición:** Sesión de `finanzas.demo`.
- **Pasos:**
  1. Crear un cliente con RUT 77.777.777-8.
  2. Crear un proveedor con RUT 77.777.777-8.
  3. Repetir ambas altas llamando directamente la API, sin pasar por el formulario.
- **Resultado esperado:** Las cuatro altas se rechazan con un error de validación del RUT. No se guarda ningún registro.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-17 · Un mismo RUT como cliente y proveedor

- **Tarea:** B4, D1 · HU-01, HU-02
- **Disponibilidad:** Bloqueado: faltan B4 y D1.
- **Precondición:** CLI-03 cargado con RUT 99.999.999-9. PRV-03 sin cargar.
- **Pasos:**
  1. Con `finanzas.demo`, crear el proveedor PRV-03 con el RUT 99.999.999-9.
  2. Consultar la base de prueba por ese RUT.
- **Resultado esperado:** El alta se acepta. Hay un solo tercero con ese RUT, enlazado a una ficha de cliente y a una de proveedor.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-18 · Código de artículo duplicado

- **Tarea:** D2
- **Disponibilidad:** Bloqueado: falta D2.
- **Precondición:** ART-001 cargado. Sesión con permiso para crear artículos.
- **Pasos:**
  1. Crear un artículo con código ART-001 y nombre "Duplicado Demo".
  2. Recargar el catálogo.
- **Resultado esperado:** La API rechaza el código duplicado y la pantalla lo explica. El catálogo tiene un solo ART-001.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-19 · Umbrales de stock inválidos

- **Tarea:** D2
- **Disponibilidad:** Bloqueado: falta D2.
- **Precondición:** ART-002 cargado con mínimo 5 y crítico 2.
- **Pasos:**
  1. Editar ART-002 con mínimo 5 y crítico 8.
  2. Editar ART-002 con mínimo -1 y crítico 0.
  3. Recargar el detalle de ART-002.
- **Resultado esperado:** Ambos cambios se rechazan. ART-002 conserva mínimo 5 y crítico 2.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-20 · El artículo no permite editar existencias

- **Tarea:** D2
- **Disponibilidad:** Bloqueado: falta D2.
- **Precondición:** Escenario base hasta M04 (ART-001 en 22).
- **Pasos:**
  1. Abrir la edición de ART-001.
  2. Enviar directamente a la API una edición de ART-001 que incluya un campo de stock con valor 100.
  3. Consultar el stock de ART-001.
- **Resultado esperado:** El formulario muestra el stock solo como lectura. La API rechaza el campo con 400 `VALIDATION_FAILED`, siguiendo la validación estricta de B1. ART-001 sigue en 22.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### C. Inventario

### CP-21 · Orden de compra con total calculado y sin cambio de stock

- **Tarea:** D9 · HU-21
- **Disponibilidad:** Bloqueado: faltan D9, D1 y D2.
- **Precondición:** Datos cargados, sin ejecutar M01. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Crear OC-DEMO-0001 a PRV-01 con 24 ART-001 a 85.000 y 6 ART-002 a 6.500.
  2. Recargar la orden.
  3. Consultar el stock de ART-001 y ART-002.
- **Resultado esperado:** La API calcula el total 2.079.000. Después de recargar se conservan proveedor, líneas y total. ART-001 y ART-002 siguen en 0.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-22 · Ingresos con documento de proveedor

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** Datos cargados, stock en 0. Sesión de `bodega.demo`.
- **Pasos:**
  1. Ejecutar M01, M02 y M03.
  2. Abrir el historial de cada artículo.
- **Resultado esperado:** ART-001 queda en 24, ART-002 en 6 y ART-003 en 50. Cada movimiento conserva tipo, proveedor, documento, cantidad, autor `bodega.demo` y fecha.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-23 · Salida de 2 a obra deja 22

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** CP-22 ejecutado (ART-001 en 24).
- **Pasos:**
  1. Ejecutar M04.
  2. Consultar el stock de ART-001 y el historial de OBR-001.
- **Resultado esperado:** ART-001 queda en 22. OBR-001 tiene un único movimiento de salida de 2 ART-001 con autor y fecha.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-24 · Doble envío de la salida

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** CP-23 ejecutado (ART-001 en 22).
- **Pasos:**
  1. Ejecutar M05: reenviar la misma petición de M04 desde la pestaña de red, o pulsar dos veces el botón de registrar al hacer M04.
  2. Consultar el stock de ART-001 y el historial de OBR-001.
- **Resultado esperado:** ART-001 sigue en 22. OBR-001 sigue con un solo movimiento de 2 ART-001.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-25 · Devolución válida

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** CP-24 ejecutado (ART-001 en 22, entregado a OBR-001: 2).
- **Pasos:**
  1. Ejecutar M06.
  2. Consultar el stock de ART-001 y lo entregado a OBR-001.
- **Resultado esperado:** ART-001 queda en 23. El saldo entregado a OBR-001 queda en 1.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-26 · Devolución excesiva

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** CP-25 ejecutado (ART-001 en 23, entregado a OBR-001: 1).
- **Pasos:**
  1. Ejecutar M07.
  2. Consultar el stock de ART-001 y el historial de OBR-001.
- **Resultado esperado:** La devolución se rechaza con un mensaje que indica que supera lo entregado. ART-001 sigue en 23, lo entregado sigue en 1 y no aparece un movimiento nuevo.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-27 · Salida mayor al stock

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** ART-001 en 23.
- **Pasos:**
  1. Ejecutar M08.
  2. Consultar el stock de ART-001 y los movimientos de OBR-001, incluidos borradores.
- **Resultado esperado:** La salida se rechaza por stock insuficiente. ART-001 sigue en 23 y no queda ningún movimiento nuevo ni borrador.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-28 · Devolución desde una obra sin entregas

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** ART-001 en 23. OBR-002 no ha recibido ART-001.
- **Pasos:**
  1. Ejecutar M09.
  2. Consultar el stock de ART-001.
- **Resultado esperado:** La devolución se rechaza. ART-001 sigue en 23.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-29 · Salida a obra finalizada

- **Tarea:** D4, D12 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** ART-001 en 23. OBR-003 en estado `finalizada`.
- **Pasos:**
  1. Ejecutar M10.
  2. Consultar el stock de ART-001 y el historial de OBR-003.
- **Resultado esperado:** La salida se rechaza porque la obra está finalizada. ART-001 sigue en 23 y OBR-003 no tiene movimientos nuevos.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-30 · Cantidades no válidas

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** ART-001 en 23.
- **Pasos:**
  1. Ejecutar M11 (salida de 0).
  2. Repetir la salida con cantidad -1, también llamando directamente la API.
  3. Consultar el stock de ART-001.
- **Resultado esperado:** Todas las salidas se rechazan con un error de validación de la cantidad. ART-001 sigue en 23.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-31 · Merma con y sin motivo

- **Tarea:** D4 · HU-09
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** ART-003 en 50.
- **Pasos:**
  1. Ejecutar M12.
  2. Ejecutar M13.
  3. Consultar el stock y el historial de ART-003.
- **Resultado esperado:** M12 se acepta y conserva el motivo. M13 se rechaza por falta de motivo. ART-003 queda en 48 con un solo movimiento de merma.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-32 · Alertas de stock bajo y crítico

- **Tarea:** D7, D4 · HU-07
- **Disponibilidad:** Bloqueado: faltan D7 y D4.
- **Precondición:** ART-002 en 6. ART-001 en 23.
- **Pasos:**
  1. Ejecutar M14 y actualizar la vista de alertas.
  2. Ejecutar M15 y actualizar la vista de alertas.
- **Resultado esperado:** Después del paso 1, ART-002 queda en 4 y aparece con alerta de stock bajo. Después del paso 2, queda en 1 y aparece con alerta crítica. ART-001 no tiene alerta.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-33 · Código desconocido y cámara denegada

- **Tarea:** D7
- **Disponibilidad:** Bloqueado: falta D7. Requiere un teléfono real.
- **Precondición:** Escenario base completo. Anotar el stock de ART-001.
- **Pasos:**
  1. En la búsqueda por código, ingresar ART-999.
  2. Volver a intentar con ART-001.
  3. Denegar el permiso de cámara y escribir ART-001 a mano.
  4. Consultar el stock y el historial de ART-001.
- **Resultado esperado:** ART-999 muestra un mensaje de código inexistente y permite intentar de nuevo. ART-001 se encuentra en los pasos 2 y 3. El stock y el historial de ART-001 no cambian.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-34 · Un fallo no deja el stock a medias

- **Tarea:** D4
- **Disponibilidad:** Bloqueado: falta D4. Se verifica con una prueba automatizada del desarrollador, no a mano.
- **Precondición:** PR de D4 con una prueba que fuerza un fallo al guardar el movimiento.
- **Pasos:**
  1. Ejecutar `yarn test:postgres` en una base de prueba.
  2. Revisar la prueba que fuerza el fallo.
- **Resultado esperado:** La prueba pasa y comprueba que, tras el fallo, el stock y los movimientos quedan como antes.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-35 · Un movimiento confirmado no se edita ni borra

- **Tarea:** D4 · HU-10
- **Disponibilidad:** Bloqueado: falta D4.
- **Precondición:** M04 confirmado.
- **Pasos:**
  1. Con `bodega.demo` y con `gerencia.demo`, intentar editar la cantidad de M04 llamando directamente la API.
  2. Intentar borrar M04 de la misma forma.
  3. Consultar el historial de OBR-001.
- **Resultado esperado:** Todos los intentos se rechazan. M04 sigue con cantidad 2, autor y fecha originales.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-36 · Bodega solicita una reversa pero no la autoriza

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Bloqueado: falta D5.
- **Precondición:** M12 confirmado (ART-003 en 48).
- **Pasos:**
  1. Con `bodega.demo`, solicitar la reversa de M12 sin motivo.
  2. Solicitarla con el motivo "Merma registrada por error (demo)."
  3. Con `bodega.demo`, intentar autorizar esa solicitud.
- **Resultado esperado:** El paso 1 se rechaza por falta de motivo. El paso 2 crea una solicitud pendiente. El paso 3 responde 403 `FORBIDDEN`. ART-003 sigue en 48.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-37 · Gerencia autoriza una sola reversa

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Bloqueado: falta D5.
- **Precondición:** CP-36 ejecutado (solicitud pendiente sobre M12).
- **Pasos:**
  1. Con `gerencia.demo`, autorizar la solicitud.
  2. Repetir la autorización.
  3. Consultar el stock y el historial de ART-003.
- **Resultado esperado:** ART-003 vuelve a 50. Existe un solo movimiento de reversa enlazado a M12 con motivo, fecha y usuario. M12 sigue consultable. El paso 2 no cambia el stock.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-38 · Rechazo de reversa

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Bloqueado: falta D5.
- **Precondición:** M14 confirmado.
- **Pasos:**
  1. Con `bodega.demo`, solicitar la reversa de M14 con motivo.
  2. Con `gerencia.demo`, rechazarla con el motivo "La salida fue correcta (demo)."
  3. Consultar el stock de ART-002 y la solicitud.
- **Resultado esperado:** ART-002 no cambia. La solicitud queda rechazada con motivo, fecha y usuario.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-39 · Conteo físico con diferencia

- **Tarea:** D5 · HU-10
- **Disponibilidad:** Bloqueado: falta D5.
- **Precondición:** Escenario base completo (ART-002 en 1).
- **Pasos:**
  1. Registrar un conteo físico de ART-002 con cantidad contada 0.
  2. Consultar el conteo y el historial de ART-002.
- **Resultado esperado:** Queda registrado el valor esperado 1, el contado 0 y la diferencia -1. El ajuste se resuelve con un movimiento trazable enlazado al conteo, con la autorización que defina D5.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-40 · Costo neto de materiales de la obra

- **Tarea:** D12
- **Disponibilidad:** Bloqueado: faltan D12 y D4.
- **Precondición:** Escenario base completo, M01 a M15.
- **Pasos:**
  1. Con `gerencia.demo`, consultar el costo de materiales de OBR-001.
- **Resultado esperado:** El costo neto de materiales es 117.500: 1 ART-001 (2 entregados menos 1 devuelto) a 85.000 y 5 ART-002 a 6.500. Los movimientos rechazados no suman.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### D. Hojas de servicio y evidencias

### CP-41 · Hoja con dos fotos

- **Tarea:** D6, B5 · HU-15, HU-18
- **Disponibilidad:** Bloqueado: faltan D6 y B5.
- **Precondición:** Sesión de `tecnico.demo` en un teléfono o navegador.
- **Pasos:**
  1. Crear la hoja HS-A en OBR-001 con 2 fotos y la firma de "Firmante Demo".
  2. Intentar enviarla.
  3. Recargar y abrir la hoja.
- **Resultado esperado:** El envío se rechaza con un mensaje que pide tres fotos. La hoja queda en borrador con lo escrito y no aparece aprobada.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-42 · Hoja sin firma

- **Tarea:** D6 · HU-15
- **Disponibilidad:** Bloqueado: falta D6.
- **Precondición:** Sesión de `tecnico.demo`.
- **Pasos:**
  1. Crear la hoja HS-B en OBR-001 con 3 fotos y sin firma.
  2. Intentar enviarla.
- **Resultado esperado:** El envío se rechaza con un mensaje que pide la firma. La hoja queda en borrador y no aparece aprobada.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-43 · Hoja completa con aprobación automática

- **Tarea:** D6, B5 · HU-15, HU-18
- **Disponibilidad:** Bloqueado: faltan D6 y B5.
- **Precondición:** Sesión de `tecnico.demo`. Anotar el stock de ART-002.
- **Pasos:**
  1. Crear la hoja HS-C en OBR-001: 3 horas, descripción, 2 ART-002 declarados, 3 fotos (antes, durante, después) y firma.
  2. Enviarla una vez.
  3. Con `gerencia.demo`, abrir la hoja.
  4. Consultar el stock de ART-002.
- **Resultado esperado:** Una sola petición deja la hoja aprobada con origen automático y fecha. Gerencia ve las tres fotos, el estado, la autora `tecnico.demo` y el origen automático. El stock de ART-002 no cambia.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-44 · Doble envío de la hoja

- **Tarea:** D6 · HU-15
- **Disponibilidad:** Bloqueado: falta D6.
- **Precondición:** HS-C lista para enviar.
- **Pasos:**
  1. Pulsar dos veces el botón de enviar, o reenviar la misma petición desde la pestaña de red.
  2. Consultar las hojas de OBR-001 y las horas registradas.
- **Resultado esperado:** Existe una sola hoja HS-C aprobada y una sola carga de 3 horas.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-45 · Hoja en obra ajena o finalizada

- **Tarea:** D6 · HU-15, HU-38
- **Disponibilidad:** Bloqueado: falta D6.
- **Precondición:** Sesión de `tecnico.demo`. Anotar el stock de los tres artículos.
- **Pasos:**
  1. Enviar HS-D en OBR-002 llamando directamente la API, porque la pantalla no debería ofrecer esa obra.
  2. Enviar HS-E en OBR-003.
  3. Consultar las hojas y el stock.
- **Resultado esperado:** HS-D responde 404 `NOT_FOUND`, como un registro fuera de alcance. HS-E se rechaza porque la obra está finalizada. No se crea ninguna hoja y el stock no cambia.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-46 · Corrección de hoja con nueva versión

- **Tarea:** D6, D12 · HU-15
- **Disponibilidad:** Bloqueado: faltan D6 y D12.
- **Precondición:** HS-C aprobada con 3 horas.
- **Pasos:**
  1. Con `tecnico.demo`, corregir HS-C para registrar 4 horas.
  2. Intentar enviar la corrección sin firma nueva.
  3. Enviarla con firma nueva y tres fotos.
  4. Abrir la hoja original y consultar las horas de OBR-001.
- **Resultado esperado:** El paso 2 se rechaza. El paso 3 crea una versión nueva enlazada a HS-C. La hoja original conserva sus 3 horas, su firma y sus fotos. OBR-001 suma 4 horas, no 7.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-47 · Archivo no permitido o sobre el límite

- **Tarea:** B5 · HU-18
- **Disponibilidad:** Bloqueado: falta B5, que define tipos y tamaño máximo.
- **Precondición:** Hoja en borrador de OBR-001.
- **Pasos:**
  1. Adjuntar un archivo de texto renombrado con extensión `.jpg`.
  2. Adjuntar una imagen más grande que el límite documentado en B5.
- **Resultado esperado:** Ambos archivos se rechazan antes de completar la operación, con un mensaje claro. La hoja no cuenta esos archivos como evidencia.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-48 · Evidencia ajena por id o enlace

- **Tarea:** B5 · HU-18, HU-38
- **Disponibilidad:** Bloqueado: falta B5.
- **Precondición:** HS-C aprobada. Enlace de una de sus fotos copiado por `tecnico.demo`.
- **Pasos:**
  1. Con `tecnico2.demo`, abrir el enlace copiado.
  2. Con `tecnico2.demo`, pedir la foto cambiando el id del archivo en la petición.
  3. Volver a abrir el enlace después de su vencimiento, sin sesión.
- **Resultado esperado:** Ningún paso entrega la imagen. Los pasos 1 y 2 responden como registro fuera de alcance (404 `NOT_FOUND`). El enlace no da acceso permanente.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-49 · Fallo de subida durante el envío

- **Tarea:** B5, D6 · HU-18
- **Disponibilidad:** Bloqueado: faltan B5 y D6.
- **Precondición:** Hoja de OBR-001 con campos completos, firma y dos fotos subidas.
- **Pasos:**
  1. Activar el modo avión mientras se sube la tercera foto.
  2. Intentar enviar la hoja.
  3. Recuperar la conexión, volver a subir la foto y enviar.
- **Resultado esperado:** En el paso 2 la hoja no se aprueba y queda en borrador. En el paso 3 se aprueba una sola vez con tres evidencias que se pueden abrir.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### E. Cobros y pagos

### CP-50 · Abono parcial a una cuenta por cobrar

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Bloqueado: falta D10.
- **Precondición:** CXC-01 cargado por 100.000, sin abonos. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Registrar ABO-01 por 30.000 con referencia TRANSF-DEMO-11.
  2. Abrir el historial de CXC-01.
- **Resultado esperado:** El saldo de CXC-01 queda en 70.000. El historial muestra fecha, monto, referencia y `finanzas.demo`.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-51 · Doble envío del abono

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Bloqueado: falta D10.
- **Precondición:** CP-50 ejecutado.
- **Pasos:**
  1. Reenviar la misma petición de ABO-01 desde la pestaña de red.
  2. Consultar CXC-01.
- **Resultado esperado:** El saldo sigue en 70.000 y el historial tiene un solo abono de 30.000.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-52 · Abono con monto no válido

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Bloqueado: falta D10.
- **Precondición:** CXC-01 con saldo 70.000.
- **Pasos:**
  1. Registrar un abono de 0 a CXC-01.
  2. Registrar un abono de -5.000, también llamando directamente la API.
- **Resultado esperado:** Ambos abonos se rechazan con un error de validación del monto. El saldo sigue en 70.000.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-53 · Cálculo de vencimientos

- **Tarea:** D10 · HU-23
- **Disponibilidad:** Bloqueado: falta D10.
- **Precondición:** CXC-01, CXC-02 y CXC-03 cargados con sus abonos. Ejecutar entre el 26-11-2026 y el 19-12-2026.
- **Pasos:**
  1. Abrir la vista de documentos pendientes y vencidos.
- **Resultado esperado:** CXC-01 aparece vencido con saldo 70.000. CXC-02 aparece pendiente y no vencido con saldo 50.000. CXC-03 aparece pagado y no vencido.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-54 · Pago parcial a proveedor

- **Tarea:** D11
- **Disponibilidad:** Bloqueado: falta D11.
- **Precondición:** CXP-01 cargado por 80.000, sin pagos. Sesión de `finanzas.demo`.
- **Pasos:**
  1. Registrar PAG-01 por 20.000 con referencia TRANSF-DEMO-21.
  2. Abrir el historial de CXP-01.
- **Resultado esperado:** El saldo de CXP-01 queda en 60.000. El historial muestra fecha, monto, referencia y `finanzas.demo`.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-55 · Doble envío del pago

- **Tarea:** D11
- **Disponibilidad:** Bloqueado: falta D11.
- **Precondición:** CP-54 ejecutado.
- **Pasos:**
  1. Reenviar la misma petición de PAG-01 desde la pestaña de red.
  2. Consultar CXP-01.
- **Resultado esperado:** El saldo sigue en 60.000 y el historial tiene un solo pago de 20.000.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-56 · Pago no válido o con referencia inexistente

- **Tarea:** D11
- **Disponibilidad:** Bloqueado: falta D11.
- **Precondición:** CXP-01 con saldo 60.000.
- **Pasos:**
  1. Registrar un pago de -20.000 a CXP-01.
  2. Registrar un pago de 20.000 contra el documento FAC-DEMO-9999, llamando directamente la API.
  3. Consultar CXP-01.
- **Resultado esperado:** Ambos pagos se rechazan y no se guarda nada. CXP-01 sigue en 60.000.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### F. Auditoría

### CP-57 · Una salida queda en la auditoría

- **Tarea:** D15 · HU-40
- **Disponibilidad:** Bloqueado: faltan D15 y D4.
- **Precondición:** M04 ejecutado. Sesión de `gerencia.demo`.
- **Pasos:**
  1. Filtrar la auditoría por la fecha de M04 y la acción de salida de inventario.
  2. Abrir el evento.
- **Resultado esperado:** Aparece un evento de M04 con autor `bodega.demo`, fecha y referencia a OBR-001 y ART-001. El evento no contiene contraseñas, JWT ni cookies.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-58 · Aprobación automática con actor Sistema

- **Tarea:** D15, D6 · HU-40
- **Disponibilidad:** Bloqueado: faltan D15 y D6.
- **Precondición:** CP-43 ejecutado. Sesión de `gerencia.demo`.
- **Pasos:**
  1. Buscar en la auditoría la aprobación de HS-C y la salida M04.
- **Resultado esperado:** La aprobación de HS-C aparece con actor "Sistema". M04 aparece con actor `bodega.demo`. Ambos se distinguen en la pantalla.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-59 · Rol sin permiso no consulta la auditoría

- **Tarea:** D15 · HU-40
- **Disponibilidad:** Bloqueado: falta D15.
- **Precondición:** Sesión de `tecnico.demo`. Supone que D15 no autoriza a Técnico a consultar la auditoría.
- **Pasos:**
  1. Llamar directamente la consulta de auditoría.
- **Resultado esperado:** Responde 403 `FORBIDDEN` sin eventos.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

### CP-60 · Gerencia reactiva sin restaurar sesiones

- **Tarea:** B3 · HU-38
- **Disponibilidad:** Ejecutable con la API que implementa A2 de #11.
- **Precondición:** CP-04 completado; conservar la cookie anterior de `consulta2.demo` y una sesión de `gerencia.demo`. Usar Origin exacto, `X-Omega-Request: 1`, sin cuerpo ni query.
- **Pasos:**
  1. Intentar `POST /api/auth/accounts/ID/reactivate` con cada uno de los seis roles; repetir con Gerencia.
  2. Consultar sesión con la cookie antigua de `consulta2.demo`.
  3. Iniciar sesión de nuevo con `consulta2.demo` y volver a probar ambas cookies.
  4. Intentar reactivar sin sesión y con Gerencia usando un ID inválido o inexistente.
- **Resultado esperado:** Solo Gerencia recibe 204 (incluido el reintento); los otros cinco roles reciben 403. Hay una sola fila `reactivated` con IDs internos de actor/destino; las denegaciones guardan `denied` sin destino. La cookie anterior sigue dando 401; el nuevo login crea otra sesión y permite acceso. No se reinician los intentos fallidos ni un bloqueo temporal vigente. Sin sesión: 401; ID inválido o inexistente con Gerencia: 404.
- **Resultado real:** _Pendiente_
- **Evidencia:** _Pendiente_
- **Estado:** No ejecutado

## Registro de ejecución

Durante V2, al ejecutar un caso:

1. Completar **Resultado real** con lo observado, la fecha, el entorno (local o Render) y el commit probado.
2. Completar **Evidencia** con el enlace a la captura, grabación o respuesta HTTP. Ocultar cookies y frases de prueba.
3. Cambiar **Estado** a `Aprobado`, `Fallido` (con el enlace al issue del error), `Bloqueado` (indicando qué falta y quién lo resuelve) o dejar `No ejecutado`.
4. Actualizar la misma columna en el índice.

`yarn test` falla si un caso `Aprobado` o `Fallido` sigue con el resultado real o la evidencia pendiente, si un caso `Fallido` no enlaza su issue, si un caso `Bloqueado` no indica qué falta o si el índice no coincide con el caso.
