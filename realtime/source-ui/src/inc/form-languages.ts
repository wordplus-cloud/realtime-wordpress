import de from "../languages/forms/de.json";
import es from "../languages/forms/es.json";
import fr from "../languages/forms/fr.json";
import it from "../languages/forms/it.json";
import nl from "../languages/forms/nl.json";
import pl from "../languages/forms/pl.json";
import hr from "../languages/forms/hr.json";
import he from "../languages/forms/he.json";
import { addLanguages } from "./translations.ts";

/**
 * Gives the package's translator the forms' words in the WordPlus languages. They are written in the shared text
 * domain, `bp-better-messages`, as the chat's fields are, but kept in files of their own (scripts/languages.mjs keeps
 * them in src/languages/forms/), so the elements' script, whose size is held, carries none of them: only a script
 * that draws a form of the builder does. The forms' i18n.ts calls it.
 */
export function addFormLanguages(): void {
    addLanguages( "bp-better-messages", { de, es, fr, it, nl, pl, hr, he } );
}
