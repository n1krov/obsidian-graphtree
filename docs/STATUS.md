# Estado del Proyecto (`STATUS.md`)

> Este documento es el punto de entrada de la fuente de verdad del proyecto. Debe mantenerse actualizado tras cada cambio relevante en especificaciones, arquitectura o implementación.

## Fase Actual

**Fase 1: Implementación v1 (Pendiente build y prueba manual en Obsidian)**

- Código fuente de v1 implementado en `src/` conforme a [01-linking-rules.md](specs/01-linking-rules.md).
- Suite de 28 tests unitarios y de integración escrita en `tests/` (`Vitest`) y verificada offline vía Node 26 (28/28 aprobados).
- Pendiente en un entorno con acceso a npm: ejecutar `npm install`, `npm run typecheck`, `npm test`, `npm run build` y prueba manual en un vault de Obsidian.

## Estado de Especificaciones

| ID | Nombre de Spec | Archivo | Estado |
| :--- | :--- | :--- | :--- |
| `00` | Project Overview | [00-project-overview.md](specs/00-project-overview.md) | Borrador |
| `01` | Linking Rules (v1) | [01-linking-rules.md](specs/01-linking-rules.md) | Implementado |

*(Estados válidos: `Borrador` | `Aprobado` | `Implementado`)*

## Decisiones de Arquitectura (ADR)

| ID | Fecha | Decisión | Estado |
| :--- | :--- | :--- | :--- |
| `ADR-001` | 2026-12-01 | **Convención de Folder Notes y alcance v1:** Cada carpeta válida tiene un nodo índice `carpeta/carpeta.md`. Archivos en raíz `/` y archivos no-Markdown (adjuntos) quedan excluidos en v1 y diferidos a v2. | Aceptado |
| `ADR-002` | 2026-12-01 | **Enlazado Bottom-Up exclusivo en YAML (`up`):** Todas las relaciones jerárquicas residen en la propiedad frontmatter `up` gestionada vía `app.fileManager.processFrontMatter()`. El cuerpo de las notas nunca es modificado y no se escucha `vault.on('modify')`. | Aceptado |
| `ADR-003` | 2026-12-01 | **Concurrencia determinista y arranque seguro:** Listeners de Vault registrados únicamente tras `workspace.onLayoutReady()`; eventos agrupados en una cola debounced (`200 ms`) con ejecución serializada (mutex), orden topológico (padres antes que hijos) y guard de supresión de re-entrada para operaciones internas del plugin. | Aceptado |
| `ADR-004` | 2026-12-01 | **Formato inequívoco del wikilink `up`:** Usar siempre ruta completa sin extensión con alias (`[[ruta/carpeta/carpeta\|carpeta]]`) para evitar colisiones silenciosas en carpetas homónimas y mantener visualización limpia en Obsidian. | Aceptado |
| `ADR-005` | 2026-12-01 | **Separación dominio puro vs adaptador Obsidian (`VaultGateway`):** La lógica de rutas, cola debounced y orquestación (`TreeSyncService`) se mantiene desacoplada de la API de Obsidian detrás de `VaultGateway` y `DeleteFolderPrompter`, habilitando tests deterministas en Node/Vitest y facilitando el mantenimiento. | Aceptado |

## Próximos Pasos Inmediatos

1. En un entorno con acceso a npm: ejecutar `npm install && npm run typecheck && npm test && npm run build`.
2. Copiar `main.js` y `manifest.json` a `<vault-de-prueba>/.obsidian/plugins/graphtree/` y validar manualmente `AC-01` a `AC-15` en Obsidian (incluyendo Graph View y `autoUpdateInternalLinks` activado/desactivado).
3. Completar [00-project-overview.md](specs/00-project-overview.md), `LICENSE` y campos descriptivos de `manifest.json` para el primer release (`0.1.0`).
