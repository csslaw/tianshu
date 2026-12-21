import { SCRATCH_PROJECT_TITLE } from "../settings/ProjectSettingsPanel.logic";

/** The folder-less project is stored under an English title; every screen shows it in the UI language. */
export function projectDisplayTitle(
  project: { readonly title: string; readonly isScratch?: true | undefined },
  text: (source: string) => string,
): string {
  return project.isScratch === true || project.title === SCRATCH_PROJECT_TITLE
    ? text("No project")
    : project.title;
}
