// Google Drive button. It stays hidden until all three values are filled in.
// They identify the website, not a person, and are meant to be public. Never put a Gemini key here.
export const DRIVE = {
  clientId: "",  // OAuth client ID, ends with .apps.googleusercontent.com
  apiKey: "",    // API key limited to the Google Picker API and to this website
  appId: "",     // project number
};

// Usage and error log: the address of the Google Apps Script web app attached to the owner's sheet
// (https://script.google.com/macros/s/.../exec). Empty means nothing is logged.
export const LOG = "https://script.google.com/macros/s/AKfycbymQ8gfY5cmGdz9YMUbimrVypsAKktqEJuJbpmbR4J8rAQ3n1gbDnMoeUw0zRmiF9po7Q/exec";
