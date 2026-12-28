import { createFileRoute } from "@tanstack/react-router";
import { HerdrPage } from "../herdr/HerdrPage";

export const Route = createFileRoute("/_chat/herdr")({ component: HerdrPage });
