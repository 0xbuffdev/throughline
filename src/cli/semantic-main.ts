#!/usr/bin/env node
import { runSemanticCli } from "./semantic";

process.exitCode = runSemanticCli(process.argv.slice(2));
