// Voice previews shown on the home page: the same files and names the agent editor uses
// (App.tsx NATION_LANG_MAP, public/previews). Peaks were measured from each file (56 bars, 0-100),
// so the drawn waveform matches what plays. Regenerate if a preview file changes.
export interface VoiceSample { name: string; file: string; gender: "Female" | "Male"; seconds: number; peaks: number[] }
export interface VoiceLanguage { lang: string; native: string; voices: VoiceSample[] }

export const VOICE_LANGUAGES: VoiceLanguage[] = [
  { lang: "Hindi", native: "हिन्दी", voices: [
    { name: "Priya", file: "/previews/kore_hi.wav", gender: "Female", seconds: 6.8, peaks: [78, 79, 35, 77, 17, 6, 6, 6, 100, 92, 58, 48, 52, 6, 6, 6, 6, 100, 41, 66, 60, 49, 29, 68, 11, 49, 84, 34, 43, 37, 30, 9, 6, 6, 57, 65, 100, 100, 68, 43, 35, 42, 88, 79, 51, 31, 30, 64, 74, 51, 76, 33, 56, 36, 6, 6] },
    { name: "Arjun", file: "/previews/puck_hi.wav", gender: "Male", seconds: 7.3, peaks: [67, 87, 85, 65, 40, 6, 84, 29, 79, 95, 95, 53, 6, 6, 6, 100, 52, 68, 78, 81, 51, 44, 59, 90, 85, 79, 58, 66, 51, 37, 6, 6, 30, 85, 84, 95, 72, 100, 42, 37, 45, 85, 88, 73, 54, 57, 53, 56, 48, 60, 73, 59, 33, 63, 6, 6] },
    { name: "Kavita", file: "/previews/aoede_hi.wav", gender: "Female", seconds: 7.5, peaks: [6, 34, 76, 58, 46, 41, 14, 6, 6, 96, 62, 55, 53, 45, 25, 6, 6, 100, 91, 54, 54, 63, 62, 62, 29, 57, 55, 41, 33, 37, 42, 23, 6, 6, 6, 85, 82, 97, 60, 52, 55, 40, 63, 82, 42, 61, 55, 54, 60, 56, 56, 43, 61, 61, 6, 6] },
    { name: "Vijay", file: "/previews/charon_hi.wav", gender: "Male", seconds: 7.5, peaks: [97, 96, 29, 94, 76, 6, 6, 8, 100, 91, 85, 77, 61, 9, 6, 6, 6, 100, 100, 77, 83, 95, 94, 78, 69, 100, 94, 19, 100, 83, 54, 6, 6, 6, 54, 82, 100, 91, 100, 80, 36, 80, 94, 97, 84, 94, 63, 77, 96, 100, 92, 98, 56, 60, 6, 6] },
  ] },
  { lang: "English", native: "English", voices: [
    { name: "Deepa", file: "/previews/leda_en.wav", gender: "Female", seconds: 4.7, peaks: [21, 57, 69, 60, 56, 31, 6, 15, 85, 72, 53, 40, 46, 28, 9, 6, 6, 6, 80, 57, 26, 29, 28, 36, 43, 23, 38, 48, 22, 6, 6, 6, 49, 80, 41, 57, 64, 32, 100, 58, 46, 47, 47, 39, 33, 44, 61, 41, 35, 29, 34, 26, 12, 6, 6, 6] },
    { name: "Amit", file: "/previews/charon_en.wav", gender: "Male", seconds: 4.5, peaks: [66, 96, 89, 66, 35, 6, 6, 66, 78, 72, 46, 53, 16, 6, 6, 6, 6, 6, 73, 91, 40, 37, 48, 36, 57, 47, 41, 22, 6, 6, 6, 6, 8, 100, 68, 42, 79, 39, 83, 88, 64, 66, 49, 41, 53, 55, 20, 47, 7, 38, 24, 26, 8, 6, 6, 6] },
    { name: "Aditi", file: "/previews/aoede_en.wav", gender: "Female", seconds: 4.8, peaks: [81, 86, 100, 80, 52, 24, 6, 24, 99, 92, 78, 56, 76, 62, 25, 6, 6, 6, 66, 99, 100, 35, 41, 47, 45, 47, 23, 62, 57, 26, 6, 6, 6, 6, 100, 76, 36, 89, 27, 85, 65, 72, 52, 43, 49, 39, 29, 55, 15, 42, 46, 59, 23, 6, 6, 6] },
    { name: "Rohan", file: "/previews/puck_en.wav", gender: "Male", seconds: 4.8, peaks: [26, 73, 85, 91, 60, 25, 6, 13, 52, 81, 63, 42, 40, 57, 34, 8, 6, 6, 6, 85, 84, 40, 39, 37, 34, 42, 39, 48, 28, 7, 6, 6, 6, 6, 100, 48, 67, 76, 8, 34, 100, 50, 43, 49, 33, 40, 29, 46, 41, 40, 40, 24, 23, 7, 6, 6] },
  ] },
  { lang: "Bengali", native: "বাংলা", voices: [
    { name: "Tanu", file: "/previews/kore_bn.wav", gender: "Female", seconds: 6.9, peaks: [100, 75, 52, 6, 6, 39, 82, 44, 100, 86, 92, 51, 34, 15, 6, 6, 6, 53, 59, 60, 71, 93, 63, 66, 77, 53, 37, 26, 20, 57, 62, 73, 53, 40, 29, 6, 6, 6, 6, 100, 36, 46, 45, 37, 84, 60, 86, 54, 63, 100, 55, 52, 13, 29, 6, 6] },
    { name: "Bimal", file: "/previews/puck_bn.wav", gender: "Male", seconds: 6.7, peaks: [85, 78, 65, 28, 6, 100, 100, 65, 73, 59, 85, 37, 43, 11, 6, 6, 6, 64, 58, 48, 82, 60, 57, 57, 55, 37, 45, 21, 67, 52, 100, 50, 46, 22, 6, 6, 6, 6, 100, 43, 57, 56, 40, 27, 88, 81, 91, 55, 50, 100, 56, 84, 19, 29, 8, 6] },
    { name: "Payel", file: "/previews/aoede_bn.wav", gender: "Female", seconds: 6.9, peaks: [99, 81, 58, 6, 6, 6, 100, 66, 56, 89, 42, 64, 42, 58, 14, 6, 6, 6, 6, 69, 74, 69, 78, 61, 53, 55, 48, 44, 40, 46, 87, 69, 90, 42, 36, 6, 6, 6, 6, 100, 68, 44, 43, 37, 58, 67, 69, 51, 60, 82, 70, 63, 38, 39, 6, 6] },
  ] },
  { lang: "Gujarati", native: "ગુજરાતી", voices: [
    { name: "Dhara", file: "/previews/kore_gu.wav", gender: "Female", seconds: 8.4, peaks: [100, 100, 48, 83, 6, 6, 6, 6, 87, 55, 61, 48, 53, 6, 6, 6, 6, 39, 57, 88, 87, 64, 56, 62, 17, 100, 71, 52, 66, 51, 6, 6, 6, 6, 25, 100, 84, 100, 80, 47, 36, 40, 65, 89, 92, 78, 55, 43, 51, 35, 48, 39, 71, 22, 6, 6] },
    { name: "Parth", file: "/previews/puck_gu.wav", gender: "Male", seconds: 9.0, peaks: [99, 100, 68, 53, 6, 6, 6, 15, 78, 64, 80, 36, 40, 6, 6, 6, 6, 92, 47, 46, 40, 62, 41, 50, 100, 100, 54, 57, 54, 11, 6, 6, 6, 40, 97, 81, 100, 100, 79, 45, 9, 91, 48, 77, 89, 79, 68, 68, 56, 81, 100, 44, 36, 24, 11, 6] },
  ] },
  { lang: "Kannada", native: "ಕನ್ನಡ", voices: [
    { name: "Lakshmi", file: "/previews/kore_kn.wav", gender: "Female", seconds: 9.1, peaks: [84, 69, 100, 100, 76, 6, 6, 32, 58, 78, 59, 81, 6, 6, 6, 6, 60, 72, 43, 38, 47, 39, 72, 40, 100, 78, 69, 87, 48, 44, 6, 6, 6, 6, 100, 100, 34, 72, 42, 47, 71, 72, 32, 77, 95, 80, 68, 57, 70, 41, 89, 42, 61, 40, 9, 6] },
    { name: "Karthik", file: "/previews/puck_kn.wav", gender: "Male", seconds: 8.0, peaks: [6, 62, 100, 63, 100, 65, 22, 6, 18, 91, 100, 59, 69, 30, 6, 6, 6, 99, 100, 77, 49, 88, 73, 69, 55, 54, 51, 87, 70, 29, 15, 6, 6, 6, 75, 100, 72, 65, 61, 50, 76, 68, 75, 100, 76, 53, 57, 55, 77, 69, 73, 49, 66, 38, 6, 6] },
  ] },
  { lang: "Malayalam", native: "മലയാളം", voices: [
    { name: "Anjali", file: "/previews/kore_ml.wav", gender: "Female", seconds: 6.1, peaks: [100, 80, 81, 25, 6, 6, 6, 6, 6, 93, 89, 92, 55, 73, 98, 95, 88, 79, 25, 94, 73, 63, 49, 53, 6, 6, 6, 6, 6, 28, 96, 82, 57, 69, 59, 69, 81, 40, 49, 82, 77, 92, 78, 71, 81, 69, 71, 66, 54, 39, 44, 71, 39, 22, 6, 6] },
    { name: "Hari", file: "/previews/puck_ml.wav", gender: "Male", seconds: 5.9, peaks: [78, 86, 72, 48, 11, 6, 6, 6, 6, 63, 62, 86, 65, 86, 78, 87, 76, 58, 48, 85, 72, 65, 67, 56, 53, 6, 6, 6, 6, 6, 43, 93, 84, 42, 73, 59, 77, 69, 47, 61, 90, 100, 60, 66, 63, 54, 52, 80, 48, 27, 59, 66, 44, 33, 6, 6] },
  ] },
];
