/**
 * Business Studio layout shell.
 *
 * OpenPage is the sole Website Studio editor and owns Undo/Redo, immutable Version History
 * (`/api/studio/openpage/rollback`), and the AI Website Builder (`AgentPanel`), so no competing
 * legacy overlays are mounted on top of the OpenPage canvas.
 */
export default async function BusinessStudioLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
