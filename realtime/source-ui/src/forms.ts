// @wordplus/realtime-ui/forms: the forms of the builder. The rules every side of a form shares (core.ts, with the cases
// every implementation passes in vectors.json): which fields and pages show, where a page goes next, whether an answer
// is taken, and what is wrong with a definition. The fields the chat's do not draw, the steps, the summary of errors,
// and FormView, which draws a whole definition, the builder's canvas too. A script of its own, so the chat's and the
// elements' carry none of it: its stylesheet is dist/forms.css, or styles/forms/_forms.scss for a host that builds its
// own, beside the chat's fields (dist/chat.css, or styles/chat/_fields.scss).

export * from "./components/forms/core.ts";
export {
    AddressField, ChecksField, CountryField, DateField, Divider, DropdownField, EmailField, Heading, HiddenField, ManyOfField, NameField, NumberField,
    OneOfField, PhoneField, RatingField, ScaleField, TextBlock, TimeField, UrlField,
    type AddressFieldProps, type AddressValue, type ChecksFieldProps, type CountryFieldProps, type DropdownFieldProps, type HeadingProps, type LineFieldProps,
    type ManyOfFieldProps, type MomentFieldProps, type NameFieldProps, type NameValue, type NumberFieldProps, type OneOfFieldProps,
    type RatingFieldProps, type ScaleFieldProps, type TextBlockProps,
} from "./components/forms/fields.tsx";
export { FormErrors, FormView, Steps, errorText, type FormErrorsProps, type FormFieldContext, type FormViewProps, type StepsProps } from "./components/forms/view.tsx";
export { ADDRESS_LAYOUTS, COUNTRY_CODES, GENERAL_ADDRESS, addressLayout, countryName, countryOptions, pageLanguage, type AddressLayout, type AddressPart } from "./components/forms/countries.ts";
export { addFormLanguages } from "./inc/form-languages.ts";
// The chat's fields the forms draw too, the very ones of the chat entry.
export { CheckboxesField, ChoiceField, ConsentField, FilesField, ParagraphField, TextField } from "./components/chat/form-fields.tsx";
