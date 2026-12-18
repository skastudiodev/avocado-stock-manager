/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        avocado: {
          50: '#f3faf0',
          100: '#e3f5dd',
          200: '#c8eabf',
          300: '#9fd994',
          400: '#6fc063',
          500: '#4aa53e',
          600: '#37862e',
          700: '#2d6a26',
          800: '#275522',
          900: '#22471e',
          950: '#0e2710',
        },
      },
    },
  },
  plugins: [],
}
