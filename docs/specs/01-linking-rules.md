# Spec 01: Linking Rules (v1)

- **ID:** `01`
- **Estado:** Aprobado
- **Versión objetivo:** v1
- **Última actualización:** 2026-12-01

---

## 1. Objetivo

Definir las reglas de negocio, el modelo de eventos y el control de concurrencia para mantener sincronizada automáticamente la jerarquía de carpetas del vault con un grafo de notas Markdown en Obsidian mediante *Folder Notes* y enlaces *bottom-up* en frontmatter YAML (`up`).

---

## 2. Alcance y Exclusiones (v1)

### 2.1 Incluido (In-Scope)
- Gestión automática del ciclo de vida de **Folder Notes** para directorios válidos.
- Enlazado jerárquico *bottom-up* exclusivamente para archivos Markdown (`.md`) mediante la propiedad YAML `up`.
- Sincronización en tiempo real ante eventos del vault (`create`, `rename`, `delete`) agrupados en una cola con *debounce*.
- Configuración básica de carpetas ignoradas.

### 2.2 Excluido (Out-of-Scope — Diferido a v2)
- Archivos ubicados directamente en la raíz del vault (`/`): no se enlazan a ningún nodo raíz (y si una nota se mueve a `/`, pierde su propiedad `up`).
- Archivos no-Markdown (PDF, imágenes, audio, video, binarios u otros adjuntos): permanecen sin enlazar en v1.
- Sincronización retroactiva masiva de un vault preexistente al instalar el plugin *(se evaluará como comando manual dedicado en una spec posterior)*.
- Modificación del cuerpo Markdown de las notas o generación de índices/listas de hijos dentro del cuerpo del *Folder Note*.

### 2.3 Carpetas Ignoradas
- **Por defecto (siempre ignoradas):** `.obsidian/`, `.git/`, `.trash/`.
- **Configurables:** Lista de rutas/patrones definida por el usuario en settings del plugin.
- **Herencia:** Si una carpeta está ignorada, todas sus subcarpetas y archivos descendientes también quedan ignorados.

---

## 3. Definiciones e Invariantes del Dominio

- **Carpeta válida (`isValidFolder`):** Todo `TFolder` que no es la raíz del vault (`folder.isRoot() === false`) y cuya ruta no pertenece ni desciende de una carpeta ignorada.
- **Folder Note (`isFolderNote`):** Todo `TFile` con extensión `.md` ubicado dentro de una carpeta válida cuyo `basename` coincide exactamente con el `name` de su carpeta contenedora inmediata (`file.parent.name === file.basename`, p. ej. `ruta/carpeta1/carpeta1.md`).
- **Invariante de no auto-enlace:** Un *Folder Note* **nunca** puede tener `up` apuntando a sí mismo; si su carpeta es de primer nivel, no tiene `up`; si es subcarpeta, su `up` apunta al *Folder Note* de su carpeta padre.
- **Invariante de inmutabilidad del cuerpo:** El plugin **nunca** modifica el contenido fuera del bloque frontmatter YAML de ninguna nota ni *Folder Note*.

---

## 4. Reglas Funcionales

### 4.1 Creación de Nodos de Carpeta (`create` sobre `TFolder`)
- Cuando se crea una carpeta válida `ruta/carpeta1/`:
  1. Se verifica si ya existe `ruta/carpeta1/carpeta1.md`. Si no existe, se crea automáticamente.
  2. Si `carpeta1/` es una subcarpeta dentro de una carpeta válida `carpetaPadre/` (es decir, `folder.parent` no es raíz):
     - `carpeta1.md` se crea (o actualiza si ya existía sin el enlace correcto) con el frontmatter YAML `up` apuntando al *Folder Note* de `carpetaPadre/`.
     - Si el *Folder Note* de `carpetaPadre/` aún no existía, debe garantizarse su creación antes o durante el mismo ciclo de procesamiento.
  3. Si `carpeta1/` es una carpeta de primer nivel (hija directa de `/`):
     - `carpeta1.md` **no** debe contener la propiedad `up`.

### 4.2 Enlazado Bottom-Up de Notas Markdown (`create` / movimiento sobre `TFile`)
- Cuando se crea un archivo `.md` que **no** es un *Folder Note* dentro de una carpeta válida `ruta/carpeta1/`, o se mueve hacia ella desde otra ubicación:
  - El plugin actualiza su frontmatter mediante `this.app.fileManager.processFrontMatter()` estableciendo la propiedad `up` apuntando al *Folder Note* de `carpeta1/` (`carpeta1.md`).
- Si un archivo `.md` se mueve a la raíz del vault (`/`):
  - El plugin elimina la propiedad `up` de su frontmatter mediante `this.app.fileManager.processFrontMatter()` (usando `delete frontmatter.up`).
- Si la carpeta destino está ignorada:
  - El plugin aplica **no-intervención estricta**: no crea *Folder Note* ni modifica notas (ni su `up` previo) dentro de carpetas ignoradas.
- **Idempotencia:** Si el valor actual de `up` ya coincide exactamente con el valor esperado, no se realiza modificación innecesaria.

### 4.3 Sincronización por Renombrado (`rename`)

#### 4.3.1 Renombrado o movimiento de Carpeta (`TFolder`)
- **Renombrado en el mismo padre (`carpeta1/` → `nuevoNombre/`):**
  - El plugin localiza el antiguo *Folder Note* en `nuevoNombre/carpeta1.md` y lo renombra a `nuevoNombre/nuevoNombre.md` mediante `this.app.fileManager.renameFile()` para que Obsidian propague la actualización de wikilinks.
  - Además, reconcilia la propiedad `up` de los hijos directos (`.md` y *Folder Notes* de subcarpetas inmediatas) para cubrir desactivación de *"Automatically update internal links"* o actualización de alias *(ver Sección 6.1 y 6.6)*.
- **Movimiento de carpeta a otro padre (`padreA/carpeta1/` → `padreB/carpeta1/` o `/carpeta1/`):**
  - Si el nuevo padre es una carpeta válida (`padreB/`), se actualiza el `up` de `carpeta1.md` para apuntar a `padreB.md`.
  - Si el nuevo padre es la raíz (`/`), se elimina la propiedad `up` de `carpeta1.md`.
  - Si se mueve hacia una carpeta ignorada, deja de ser gestionada por el plugin.

#### 4.3.2 Renombrado o movimiento manual de un *Folder Note* (`TFile`)
- Si el usuario renombra manualmente `carpeta1/carpeta1.md` a `carpeta1/otroNombre.md` (o intenta moverlo fuera de `carpeta1/`) mientras `carpeta1/` sigue existiendo con ese nombre:
  - El plugin **revierte** el nombre/ubicación a `carpeta1/carpeta1.md` mediante `this.app.fileManager.renameFile()` (suprimiendo la re-entrada del evento `rename`) y muestra un `Notice` informando que el nombre del *Folder Note* está acoplado al de su directorio.
  - Si el usuario desea cambiar el nombre del nodo, debe renombrar la carpeta contenedora.

### 4.4 Protección contra Borrado de *Folder Notes* (`delete`)
- Si se elimina `carpeta1/carpeta1.md` (desde Obsidian o externamente) y, tras evaluar el lote en la cola debounced, la carpeta `carpeta1/` **aún existe** como `TFolder` válido:
  - El plugin abre un `Modal` de advertencia crítica indicando que el archivo eliminado es el índice del directorio y que confirmar la eliminación destruirá toda la carpeta `carpeta1/` y su contenido.
  - **Opciones del Modal:**
    1. **Cancelar (Recrear índice)** *(acción por defecto / segura)*: Regenera `carpeta1/carpeta1.md` (con su propiedad `up` correspondiente si tiene carpeta padre) y conserva intacto el directorio. El modal debe aclarar que, al haberse borrado previamente el archivo, se recreará el índice sin su cuerpo anterior (recuperable desde papelera / File Recovery si contenía texto).
    2. **Eliminar todo el directorio** *(acción destructiva, con énfasis visual de peligro)*: Envía la carpeta completa a la papelera mediante `this.app.vault.trash(folder, true)` registrando previamente la rama en el set de operaciones internas para no disparar nuevos modales por subcarpetas.
- Si el evento `delete` de `carpeta1.md` ocurrió como parte del borrado de la carpeta completa `carpeta1/` (es decir, al procesar el lote `carpeta1/` ya no existe en el vault), **no se muestra ningún Modal** ni se recrea ningún archivo.

---

## 5. Arquitectura de Eventos y Control de Concurrencia

### 5.1 Registro de Eventos y Arranque Seguro
- Los listeners del Vault (`create`, `rename`, `delete`) deben registrarse **exclusivamente dentro de `this.app.workspace.onLayoutReady(() => { ... })`**.
- **Motivo:** En Obsidian, `vault.on('create')` se dispara para todos los archivos y carpetas preexistentes durante la carga inicial del vault. Registrar el listener antes de `onLayoutReady` provocaría una tormenta de miles de eventos al iniciar la aplicación.
- No se escucha el evento `vault.on('modify')` en v1, eliminando la principal fuente de bucles infinitos de escritura.

### 5.2 Cola con Debounce y Ejecución Serializada
- **Ventana de debounce:** `200 ms` desde el último evento recibido antes de ejecutar el *flush* del lote acumulado.
- **Serialización (Mutex / Promise Queue):** Si llegan nuevos eventos mientras un *flush* está ejecutando operaciones asíncronas (`create`, `renameFile`, `processFrontMatter`, `trash`), se acumulan en el siguiente lote y el nuevo *flush* espera a que termine el anterior antes de ejecutarse.
- **Orden determinista dentro de cada *flush*:**
  1. **Renombrados de carpetas (`TFolder`):** Por profundidad ascendente.
  2. **Creaciones de carpetas (`TFolder`):** Por profundidad ascendente (padres antes que subcarpetas) para asegurar la existencia del *Folder Note* padre antes de enlazar hijos.
  3. **Protección de renombrados manuales de *Folder Notes* (`TFile`).**
  4. **Enlazado / des-enlazado de archivos `.md` (`create` y `rename` de `TFile`):** Deduplicados por ruta final actual.
  5. **Evaluación de borrados de *Folder Notes* (`delete`):** Verificando si la carpeta padre sigue existiendo antes de encolar el `Modal`.

### 5.3 Prevención de Bucles Infinitos (Supresión de Re-entrada)
- Todas las mutaciones iniciadas por el propio plugin (`vault.create`, `fileManager.renameFile`, `vault.trash`) deben registrar temporalmente la ruta/prefijo afectada en un registro de operaciones internas (`InternalOperationGuard`) para ignorar los eventos reflejo que Obsidian emite inmediatamente después.
- Las marcas de supresión deben limpiarse en bloques `finally` (o con TTL corto de seguridad si el evento es asíncrono) para evitar fugas de estado.

### 5.4 Manejo de Errores
- Errores de parseo YAML en `processFrontMatter` (frontmatter malformado en una nota del usuario) o errores de I/O puntuales deben capturarse por archivo individual (`try/catch`), registrarse en consola con prefijo `[GraphTree]` y notificarse sin abortar el resto del lote.

---

## 6. Casos Borde (Edge Cases) y Riesgos Técnicos

### 6.1 Colisión de nombres duplicados entre carpetas distintas (`ADR-004`)
- **Problema:** Si existen `proyectoA/docs/docs.md` y `proyectoB/docs/docs.md`, usar el wikilink corto `up: "[[docs]]"` es ambiguo en Obsidian y corrompe el grafo enlazando notas al nodo equivocado. Además, crear una segunda carpeta `docs/` meses después volvería ambiguos todos los `[[docs]]` previos.
- **Formato adoptado:** Usar siempre ruta completa sin extensión con alias del nombre de la carpeta:
  ```yaml
  up: "[[proyectoA/docs/docs|docs]]"
  ```
- Al renombrar una carpeta (`carpeta1/` → `nuevoNombre/`), el handler de `rename` reconcilia el campo `up` de sus hijos directos para garantizar la actualización tanto de la ruta como del alias `|nuevoNombre`.

### 6.2 Borrado de carpetas con subcarpetas / borrados externos (Sync, Git)
- Al eliminar una carpeta con subcarpetas, Obsidian dispara `delete` para los archivos internos antes que para la carpeta. La evaluación diferida (200 ms) verificando la existencia actual del `TFolder` evita falsos positivos y carpetas "zombie".
- Si un borrado externo (Git / Obsidian Sync) elimina múltiples *Folder Notes* sin eliminar sus carpetas, los modales deben presentarse de a uno en cola (o consolidarse) para evitar superposición de diálogos y clicks destructivos accidentales.

### 6.3 Pérdida del cuerpo al "Restaurar índice" en `delete`
- `vault.on('delete')` se dispara post-eliminación y la API pública de Obsidian no provee `untrash()`. Por ello, "Cancelar" **recrea un Folder Note nuevo** (solo frontmatter), no restaura contenido previo del cuerpo. La redacción del Modal debe reflejar esto con total transparencia.

### 6.4 Colisión de archivo al renombrar carpeta
- Si `carpeta1/` contiene `carpeta1.md` y un archivo normal `nuevoNombre.md`, y el usuario renombra `carpeta1/` → `nuevoNombre/`, renombrar `carpeta1.md` → `nuevoNombre.md` colisionaría con un archivo ya existente.
- **Comportamiento:** El plugin **no** sobrescribe ni borra `nuevoNombre.md`; aborta el renombrado automático del antiguo `carpeta1.md` y muestra un `Notice` claro indicando el conflicto para resolución manual del usuario.

### 6.5 Movimiento de un *Folder Note* a otra carpeta
- En Obsidian, mover un archivo dispara `vault.on('rename', file, oldPath)` igual que renombrarlo.
- **Comportamiento adoptado:** Revertir el *Folder Note* a su carpeta original (`carpeta1/carpeta1.md`) con `Notice`, siempre que la carpeta original siga existiendo y no haya colisión en destino.

### 6.6 Dependencia de *"Automatically update internal links"* en Obsidian
- `fileManager.renameFile()` solo actualiza wikilinks automáticamente si la preferencia del usuario `autoUpdateInternalLinks` está habilitada en Obsidian (y no actualiza aliases). Por eso la Sección 4.3.1 exige reconciliar `up` en hijos directos tras renombrar una carpeta.

### 6.7 Creación interactiva de carpeta `Untitled` desde UI de Obsidian
- Al pulsar "New folder" en Obsidian se crea primero `Untitled/` y luego el usuario la renombra. El flujo `create` → `Untitled/Untitled.md` seguido de `rename` → `NombreReal/NombreReal.md` funciona de forma consistente sin intervención especial gracias a la cola debounced.

### 6.8 Movimiento de nota hacia una carpeta ignorada
- Si una nota gestionada (`proyectos/nota.md` con `up: "[[...]]"`) se mueve hacia una carpeta ignorada (p. ej. `Templates/nota.md`):
  - **Comportamiento adoptado (No-intervención estricta):** El plugin no modifica ningún archivo ubicado dentro de una carpeta ignorada (preserva su contenido y frontmatter intactos).

### 6.9 Propiedad `up` preexistente y YAML malformado
- Si una nota `.md` movida o creada en una carpeta válida ya posee una propiedad `up` con otro valor (o tipo distinto), v1 sobrescribe `up` con el *Folder Note* contenedor.
- Si el frontmatter YAML está corrupto, `processFrontMatter` lanzará error; se captura y se notifica al usuario sin modificar el archivo.

---

## 7. Criterios de Aceptación Verificables

- [ ] **AC-01 (Arranque limpio):** Al habilitar el plugin o abrir Obsidian con un vault existente, no se disparan eventos de creación masiva ni se modifican archivos antes de interacción del usuario (`onLayoutReady`).
- [ ] **AC-02 (Carpeta primer nivel):** Al crear `proyectos/`, se crea automáticamente `proyectos/proyectos.md` sin propiedad `up` en su frontmatter.
- [ ] **AC-03 (Subcarpeta anidada):** Al crear `proyectos/backend/`, se crea `proyectos/backend/backend.md` con `up` apuntando al *Folder Note* de `proyectos/`.
- [ ] **AC-04 (Creación de nota):** Al crear `proyectos/backend/api.md`, su frontmatter adquiere `up` apuntando al *Folder Note* de `backend/` sin alterar el cuerpo de la nota.
- [ ] **AC-05 (Movimiento entre carpetas):** Al mover `proyectos/backend/api.md` a `proyectos/frontend/api.md`, su propiedad `up` se actualiza al *Folder Note* de `frontend/`.
- [ ] **AC-06 (Movimiento a raíz):** Al mover `proyectos/frontend/api.md` a `/api.md`, se elimina la propiedad `up` de su frontmatter y se preservan el resto de propiedades YAML y el cuerpo.
- [ ] **AC-07 (Renombrado de carpeta):** Al renombrar `proyectos/backend/` a `proyectos/servicios/`, `proyectos/servicios/backend.md` se renombra a `proyectos/servicios/servicios.md` y todas sus notas hijas directas y subcarpetas directas quedan con `up` apuntando al nuevo *Folder Note* (incluso si `autoUpdateInternalLinks` está desactivado).
- [ ] **AC-08 (Renombrado manual de Folder Note):** Al renombrar manualmente `proyectos/proyectos.md` a `proyectos/indice.md` mientras `proyectos/` existe, el plugin revierte el nombre a `proyectos/proyectos.md` sin entrar en bucle infinito y muestra un `Notice`.
- [ ] **AC-09 (Protección ante borrado — Cancelar):** Al eliminar `proyectos/proyectos.md` mientras `proyectos/` existe y elegir "Cancelar (Recrear índice)" en el Modal, se recrea `proyectos/proyectos.md` y se conservan todos los demás archivos de `proyectos/`.
- [ ] **AC-10 (Protección ante borrado — Eliminar directorio):** Al eliminar `proyectos/proyectos.md` y elegir "Eliminar todo el directorio" en el Modal, se envía `proyectos/` completo a la papelera (`vault.trash(folder, true)`) sin abrir modales adicionales por sus subcarpetas.
- [ ] **AC-11 (Borrado normal de carpeta):** Al eliminar directamente la carpeta `proyectos/` (con o sin subcarpetas), **no** se muestra ningún Modal ni se recrea ningún archivo.
- [ ] **AC-12 (Carpetas ignoradas):** Crear o mover carpetas/notas dentro de `.obsidian/`, `.git/`, `.trash/` o cualquier carpeta configurada en settings (y sus subcarpetas) no genera *Folder Notes* ni modifica frontmatter.
- [ ] **AC-13 (Operación masiva debounced):** Pegar o mover desde el SO un árbol con ≥ 3 niveles de subcarpetas y ≥ 20 archivos `.md` procesa todos los nodos en orden topológico sin race conditions, sin auto-enlaces (`carpeta.md` apuntando a `carpeta`) y con todos los `up` consistentes al finalizar.
- [ ] **AC-14 (Aislamiento de fallos):** Una nota con frontmatter YAML sintácticamente roto en un lote no impide que el resto de notas del lote sean enlazadas correctamente.
- [ ] **AC-15 (Carpetas homónimas sin colisión):** Al crear `proyectoA/docs/guia.md` y `proyectoB/docs/guia.md`, cada nota recibe un enlace `up` inequívoco con ruta completa y alias (`[[proyectoA/docs/docs|docs]]` y `[[proyectoB/docs/docs|docs]]`, respectivamente).
