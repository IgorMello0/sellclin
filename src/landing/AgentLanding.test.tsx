import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("gsap", () => ({
  gsap: {
    registerPlugin: vi.fn(),
    context: () => ({ revert: vi.fn() }),
    matchMedia: () => ({ add: vi.fn(), revert: vi.fn() }),
  },
}));
vi.mock("gsap/ScrollTrigger", () => ({ ScrollTrigger: {} }));
import AgentLanding from "./AgentLanding";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it("lets a visitor choose and confirm an illustrative appointment, without calling an API", () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<AgentLanding />);
  fireEvent.click(screen.getByRole("button", { name: "Prefiro à tarde" }));
  fireEvent.click(screen.getByRole("button", { name: "Quinta, 14h30" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar exemplo" }));
  expect(screen.getByRole("status").textContent).toContain(
    "não fez uma reserva real",
  );
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Reiniciar demonstração" }),
  );
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "Prefiro à tarde" })).toBeTruthy();
  vi.unstubAllGlobals();
});

it("switches examples and exposes FAQ answers through accessible controls", () => {
  render(<AgentLanding />);
  fireEvent.click(
    screen.getByRole("button", { name: "Quero falar com alguém" }),
  );
  expect(screen.getByText("A equipe assume a partir daqui.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Prefiro à tarde" })).toBeNull();
  const faq = screen.getByRole("button", {
    name: "Minha equipe pode assumir a conversa?",
  });
  fireEvent.click(faq);
  expect(faq.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen.getByRole("region", {
      name: "Minha equipe pode assumir a conversa?",
    }).textContent,
  ).toContain("retomar o agente");
});

it("uses the in-page demo until a commercial destination is configured", () => {
  vi.stubEnv("VITE_AGENT_LANDING_CTA_URL", "");
  const view = render(<AgentLanding />);
  expect(
    screen
      .getByRole("link", { name: "Ver o agente em ação" })
      .getAttribute("href"),
  ).toBe("#demonstracao");
  view.unmount();
  vi.stubEnv("VITE_AGENT_LANDING_CTA_URL", "https://example.com/demonstracao");
  render(<AgentLanding />);
  expect(
    screen
      .getAllByRole("link", { name: "Quero conhecer para minha clínica" })
      .every(
        (link) =>
          link.getAttribute("href") === "https://example.com/demonstracao",
      ),
  ).toBe(true);
});

it("carries the chosen example into the SellClin agenda and lets visitors explore the lead and history", () => {
  render(<AgentLanding />);
  fireEvent.click(screen.getByRole("button", { name: "Prefiro à tarde" }));
  fireEvent.click(screen.getByRole("button", { name: "Sexta, 15h" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar exemplo" }));
  const agenda = screen.getByRole("button", { name: /O horário, na agenda/ });
  expect(agenda.getAttribute("aria-pressed")).toBe("true");
  expect(
    screen.getByRole("heading", { name: "Agenda da clínica" }),
  ).toBeTruthy();
  expect(
    screen.getByText("Sexta, 15h", { selector: ".result-appointment strong" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /O lead, organizado/ }));
  expect(
    screen.getByRole("heading", { name: "Informações do lead" }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /O contexto, preservado/ }),
  );
  expect(
    screen.getByRole("heading", { name: "O contexto da conversa" }),
  ).toBeTruthy();
  expect(screen.getByText("Sexta, 15h, para avaliação.")).toBeTruthy();
});
