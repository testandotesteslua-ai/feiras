import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import webpush from "npm:web-push@3.6.7";
import { criarHandler } from "./handler.ts";

Deno.serve(criarHandler(createClient, webpush, (name) => Deno.env.get(name)));
