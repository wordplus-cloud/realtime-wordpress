// The forms' words, written with the shared text domain, `bp-better-messages`, in each call, as the chat's fields write
// theirs: a WordPress build that puts wp.i18n in this module's place finds every string, and Better Messages finds them
// in this source as it finds the others. In an app the host translates them, from the package's languages/forms/ by
// default, which addFormLanguages() gives the package's translator.
import { addFormLanguages } from "../../inc/form-languages.ts";

addFormLanguages();

export { _x, _nx, sprintf } from "../../inc/globals.ts";
