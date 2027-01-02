import { MJENGO_FEATURES } from "@/lib/mjengo/features";
import { MJENGO_MODULES } from "@/lib/mjengo/navigation";

/** The sections of the MJENGO OS plan and what each one holds. Safe for signed-out visitors. */
export function MjengoPlanContents() {
  return (
    <ul className="mt-4 grid gap-3 sm:grid-cols-2" data-mjengo-contents>
      {MJENGO_MODULES.map((module) => (
        <li key={module.key} className="rounded-sm border p-4">
          <h3 className="font-semibold">{module.label}</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            {MJENGO_FEATURES[module.key].map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
