import typography from "@tailwindcss/typography";

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        tristesse: "#07071D",
        haunted: {
          DEFAULT: "#363255",
          light: "#46416B",
          dark: "#23213A",
          surface: "#1E1B38",
        },
        brandywine: {
          DEFAULT: "#504CA5",
          light: "#6661C9",
          dark: "#3B377D",
        },
        venus: {
          DEFAULT: "#7974C3",
          light: "#9792DE",
          dark: "#5E59A6",
        },
        emotional: {
          DEFAULT: "#C66247",
          light: "#D8765C",
          dark: "#A94E36",
        },
        tart: {
          DEFAULT: "#D1BDC5",
          light: "#E3D3DA",
          dark: "#B8A2AC",
        },
      },
    },
  },
  plugins: [typography],
};

