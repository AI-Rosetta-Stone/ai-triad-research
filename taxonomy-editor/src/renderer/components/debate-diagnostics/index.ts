export { DiagnosticsWindow } from './window';
export { DiagnosticsPanel } from './panel';
export { DiagnosticsChatSidebar } from './chat';
export type { NavigateCommand } from './chat';
export {
  DIAGNOSTICS_SECTIONS, DIAGNOSTICS_GROUP_HEADERS, HOSTED_DIAGNOSTICS_EXPOSURE,
  visibleDiagnosticsSections, getDiagnosticsSection, isDiagnosticsSectionVisible,
} from './diagnosticsRegistry';
export type {
  DiagnosticsGroup, DiagnosticsSectionId, DiagnosticsSectionDef, DiagnosticsSectionHostProps, VisibleDiagnosticsSection,
} from './diagnosticsRegistry';
export { EntryDetail, entryLabel, isEntryTab, HOSTED_ENTRY_ENGINE_TABS, ENGINE_DETAILS_NOTE } from './entryDetail';
export type { EntryDetailHostProps } from './entryDetail';
export { PendingDebateDiagnostics } from './community/PendingDebateDiagnostics';
