/**
 * GitHub Actions reads `::command::` lines from stdout. Encode the characters its docs list
 * (`%`, CR, LF) so a message (e.g. an error text) can't end the annotation and start a new command.
 */
export function escapeAnnotation(text: string): string {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}
