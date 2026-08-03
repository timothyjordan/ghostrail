#!/usr/bin/env node
import process from "node:process";
import { run } from "./cli.js";

process.exit(run(process.argv.slice(2)));
