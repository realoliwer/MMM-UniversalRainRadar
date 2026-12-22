import js from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";

export default defineConfig([
    js.configs.recommended,

    {
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: "module"
        },
        rules: {
            "no-unused-vars": "warn",
            "no-undef": "error"
        }
    },

    {
        files: ["MMM-UniversalRainRadar.js"],
        languageOptions: {
            sourceType: "script",
            globals: {
                ...globals.browser,
                Module: "readonly",
                Log: "readonly"
            }
        }
    },

    {
        files: ["radarRenderer.js"],
        languageOptions: {
            sourceType: "script",
            globals: {
                ...globals.browser,
                Buffer: "readonly",
                module: "readonly"
            }
        }
    },

    {
        files: ["node_helper.js", "lib/**/*.js", "providers/**/*.js", "tests/**/*.test.js"],
        languageOptions: {
            sourceType: "commonjs",
            globals: {
                ...globals.node
            }
        }
    }
]);
