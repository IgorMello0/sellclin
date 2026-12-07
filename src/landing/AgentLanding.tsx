import React, { useLayoutEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ContactRound,
  History,
  Check,
  CheckCheck,
  Headphones,
  MessageCircle,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import "./agent.css";

gsap.registerPlugin(ScrollTrigger);

const scenarios = [
  {
    id: "agenda",
    label: "Quero agendar",
    question: "Olá! Gostaria de marcar uma avaliação.",
    responses: [
      "Olá, Marina! Que bom receber você. Sou a assistente virtual da clínica.",
      "Posso te ajudar com o agendamento. Qual período fica melhor para você?",
    ],
  },
  {
    id: "duvida",
    label: "Tenho uma dúvida",
    question: "Onde fica a clínica? Vocês têm estacionamento?",
    responses: [
      "Nossa clínica fica na Rua das Flores, 120, no Centro.",
      "Temos estacionamento no local. Posso te ajudar a escolher um horário para uma avaliação?",
    ],
  },
  {
    id: "equipe",
    label: "Quero falar com alguém",
    question: "Prefiro conversar com a recepção, por favor.",
    responses: [
      "Claro, Marina. Vou encaminhar sua conversa para a nossa equipe.",
      "A recepção continua o atendimento por aqui.",
    ],
  },
];

const faqs = [
  [
    "É um agente pronto ou é personalizado?",
    "A estrutura de atendimento é preparada para clínicas. Na implementação, adaptamos as informações, os serviços, o tom de voz e as regras ao seu negócio. O atendimento é testado antes da ativação.",
  ],
  [
    "Preciso configurar a parte técnica?",
    "Não. Nossa equipe conduz a implementação, configura as conexões e orienta sua equipe. Vocês participam fornecendo as informações da clínica e validando o atendimento.",
  ],
  [
    "Minha equipe pode assumir a conversa?",
    "Sim. A equipe pode assumir o atendimento na SellClin e retomar o agente quando fizer sentido. Situações que precisam de uma pessoa são encaminhadas para atendimento humano.",
  ],
  [
    "O agente faz agendamentos?",
    "Pode consultar opções e conduzir a escolha e a confirmação na agenda da SellClin, conforme os serviços, a disponibilidade e as regras configuradas na implementação.",
  ],
  [
    "Ele substitui uma avaliação profissional?",
    "Não. O foco é pré-atendimento e agendamento. Diagnósticos, prescrições e orientações clínicas ficam com os profissionais da clínica.",
  ],
  [
    "Como funciona a contratação?",
    "A entrega inclui uma etapa de implementação e acompanhamento conforme a proposta. Escopo, investimento, custos de uso e condições são definidos antes da contratação.",
  ],
];

function Demo({
  compact = false,
  onConfirm,
}: {
  compact?: boolean;
  onConfirm?: (slot: string) => void;
}) {
  const [scenario, setScenario] = useState(0);
  const [period, setPeriod] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const current = scenarios[scenario];
  const reset = (index: number) => {
    setScenario(index);
    setPeriod(false);
    setChosen(null);
    setConfirmed(false);
  };
  return (
    <div className={`agent-demo ${compact ? "agent-demo--compact" : ""}`}>
      <div className="demo-topbar">
        <span className="demo-clinic">
          <span className="clinic-avatar">
            <Plus size={21} />
          </span>
          <span>
            Clínica Horizonte<small>Assistente virtual</small>
          </span>
        </span>
        <span className="demo-private">
          <ShieldCheck size={15} /> WhatsApp
        </span>
      </div>
      {!compact && (
        <div
          className="demo-tabs"
          aria-label="Escolha um exemplo de atendimento"
        >
          {scenarios.map((item, index) => (
            <button
              type="button"
              key={item.id}
              onClick={() => reset(index)}
              aria-pressed={scenario === index}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      <div className="chat-body" aria-live="polite" aria-atomic="true">
        <span className="chat-date">Conversa de demonstração</span>
        <div className="chat-bubble chat-bubble--customer">
          {current.question}
          <span className="chat-time">
            09:41 <CheckCheck size={13} />
          </span>
        </div>
        <div className="chat-bubble chat-bubble--agent">
          {current.responses[0]}
          <span className="chat-time">09:41</span>
        </div>
        <div className="chat-bubble chat-bubble--agent">
          {current.responses[1]}
          <span className="chat-time">09:41</span>
        </div>
        {!compact && scenario === 0 && !period && (
          <button className="chat-choice" onClick={() => setPeriod(true)}>
            Prefiro à tarde <ArrowRight size={14} />
          </button>
        )}
        {!compact && period && (
          <>
            <div className="chat-bubble chat-bubble--customer">
              Prefiro à tarde.
            </div>
            <div className="chat-bubble chat-bubble--agent">
              Veja algumas opções para sua avaliação. Qual fica melhor?
            </div>
            <div className="slot-choices">
              {["Quinta, 14h30", "Sexta, 15h"].map((slot) => (
                <button
                  key={slot}
                  aria-pressed={chosen === slot}
                  onClick={() => {
                    setChosen(slot);
                    setConfirmed(false);
                  }}
                >
                  <CalendarDays size={14} />
                  {slot}
                </button>
              ))}
            </div>
            {chosen && !confirmed && (
              <div className="demo-confirm">
                <p>
                  Você escolheu <strong>{chosen}</strong>.
                </p>
                <button
                  className="agent-button agent-button--small"
                  onClick={() => {
                    setConfirmed(true);
                    onConfirm?.(chosen);
                  }}
                >
                  Confirmar exemplo <Check size={15} />
                </button>
              </div>
            )}
            {confirmed && (
              <div className="demo-success" role="status">
                <Check size={18} />
                <span>
                  Pronto! Este seria o seu agendamento.
                  <small>Esta demonstração não fez uma reserva real.</small>
                  <a className="demo-result-link" href="#resultado-sellclin">
                    Veja como fica na SellClin <ArrowRight size={13} />
                  </a>
                </span>
              </div>
            )}
          </>
        )}
        {scenario === 2 && (
          <div className="human-handoff">
            <Users size={15} /> A equipe assume a partir daqui.
          </div>
        )}
      </div>
      {compact ? (
        <div className="demo-composer">
          <span>Do primeiro oi ao próximo passo.</span>
          <span className="composer-send">
            <ArrowRight size={16} />
          </span>
        </div>
      ) : (
        <div className="demo-footnote">
          <span>Exemplo ilustrativo. Dados e horários fictícios.</span>
          <button
            aria-label="Reiniciar demonstração"
            onClick={() => reset(scenario)}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

export default function AgentLanding() {
  const root = useRef<HTMLDivElement>(null);
  const introAnimation = useRef<gsap.core.Timeline | null>(null);
  const resultScroll = useRef<ScrollTrigger | null>(null);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [resultView, setResultView] = useState<"lead" | "history" | "agenda">(
    "lead",
  );
  const [exampleSlot, setExampleSlot] = useState("Quinta, 14h30");
  const configuredCtaUrl = import.meta.env.VITE_AGENT_LANDING_CTA_URL as
    string | undefined;
  const ctaUrl =
    configuredCtaUrl && /^https:\/\//i.test(configuredCtaUrl)
      ? configuredCtaUrl
      : undefined;
  const safeCtaUrl =
    ctaUrl && /^https:\/\//i.test(ctaUrl) ? ctaUrl : "#demonstracao";
  useLayoutEffect(() => {
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      const context = gsap.context(() => {
        const intro = gsap.timeline({ defaults: { ease: 'power4.out' } });
        introAnimation.current = intro;
        intro
          .from('.hero-word > span', { yPercent: 115, rotate: 5, stagger: .065, duration: 1.15 })
          .from('.hero-description, .hero-actions, .hero-assurance', { y: 32, opacity: 0, duration: .8, stagger: .12 }, .5)
          .from(
            ".hero-stage",
            { x: 100, y: 50, rotateY: -22, rotateZ: 5, scale: .85, opacity: 0, duration: 1.45 },
            .2,
          )
          .from('.hero-stage .chat-date', { opacity: 0, duration: .3 }, .8)
          .from('.hero-stage .chat-bubble', { y: 22, scale: .9, opacity: 0, stagger: .6, duration: .65, ease: 'back.out(1.3)' }, 1)
          .from('.hero-outcome', { y: 35, scale: .75, opacity: 0, duration: .8, ease: 'back.out(1.8)' }, 2.8);
        gsap.from(".journey-line", {
          scaleX: 0,
          transformOrigin: "left",
          ease: "none",
          scrollTrigger: {
            trigger: ".journey",
            start: "top 75%",
            end: "bottom 60%",
            scrub: 0.7,
          },
        });
        gsap.from(".demo-orbit", {
          rotate: -75,
          ease: "none",
          scrollTrigger: {
            trigger: ".demonstration",
            start: "top bottom",
            end: "bottom top",
            scrub: 1.5,
          },
        });
        const panels = gsap.utils.toArray<HTMLElement>('.journey-track article');
        panels.forEach((panel, index) => {
          gsap.from(panel.querySelectorAll('h3, p, .journey-example'), {
            x: index % 2 ? 45 : -45, opacity: 0, stagger: .12, duration: .8,
            scrollTrigger: { trigger: panel, start: 'top 82%', toggleActions: 'play none none reverse' },
          });
          gsap.from(panel.querySelector('.journey-node'), {
            scale: .3, rotate: -45, duration: .75, ease: 'back.out(1.7)',
            scrollTrigger: { trigger: panel, start: 'top 82%', toggleActions: 'play none none reverse' },
          });
        });
        gsap.from('.human-visual .handoff-message, .human-visual .handoff-event, .human-visual .handoff-reply', {
          y: 28, opacity: 0, stagger: .4, duration: .75,
          scrollTrigger: { trigger: '.human-visual', start: 'top 76%', toggleActions: 'play none none reverse' },
        });
        gsap.from('.implementation-steps article', {
          clipPath: 'inset(0 0 100% 0)', y: 35, stagger: .18, duration: 1.1,
          scrollTrigger: { trigger: '.implementation-steps', start: 'top 82%', toggleActions: 'play none none reverse' },
        });
        gsap.from('.final-cta-inner', {
          clipPath: 'inset(10% 8% 10% 8% round 50px)',
          scrollTrigger: { trigger: '.final-cta', start: 'top 95%', end: 'top 45%', scrub: 1 },
        });
      }, root);
      return () => { introAnimation.current = null; context.revert(); };
    });
    media.add('(min-width: 1050px) and (min-height: 720px) and (prefers-reduced-motion: no-preference)', () => {
      const context = gsap.context(() => {
        resultScroll.current = ScrollTrigger.create({
          trigger: '.system-result', start: 'top 65px', end: '+=1350', pin: true,
          onUpdate: self => {
            const keys = ['lead', 'history', 'agenda'] as const;
            setResultView(keys[Math.min(2, Math.floor(self.progress * 3))]);
            root.current?.style.setProperty('--result-progress', `${self.progress * 100}%`);
          },
        });
        gsap.to('.hero-stage', { y: -65, rotateZ: 3, ease: 'none', scrollTrigger: { trigger: '.agent-hero', start: 'top top', end: 'bottom top', scrub: 1 } });
      }, root);
      return () => { resultScroll.current = null; context.revert(); };
    });
    return () => media.revert();
  }, []);

  useLayoutEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const context = gsap.context(() => {
      gsap.from('.result-pane', { y: 24, opacity: 0, duration: .55, ease: 'power3.out' });
    }, root);
    return () => context.revert();
  }, [resultView]);

  const chooseResult = (key: 'lead' | 'history' | 'agenda') => {
    setResultView(key);
    const trigger = resultScroll.current;
    if (trigger && window.scrollY >= trigger.start - 100 && window.scrollY <= trigger.end + 100) {
      const index = ['lead', 'history', 'agenda'].indexOf(key);
      window.scrollTo({ top: trigger.start + (trigger.end - trigger.start) * ((index + .4) / 3), behavior: 'smooth' });
    }
  };

  return (
    <div className="agent-page" ref={root}>
      <a href="#conteudo" className="skip-link">
        Pular para o conteúdo
      </a>
      <header className="agent-header">
        <div className="agent-container header-inner">
          <a
            href="#inicio"
            aria-label="SellClin, início desta página"
            className="agent-logo"
          >
            <img src="/logo-site.png" alt="SellClin" width="136" height="40" />
            <span>Agente de IA</span>
          </a>
          <nav aria-label="Navegação desta página">
            <a href="#como-funciona">Como funciona</a>
            <a href="#implementacao">Implementação</a>
            <a className="nav-cta" href="#demonstracao">
              Ver demonstração <ArrowUpRight size={15} />
            </a>
          </nav>
        </div>
      </header>
      <main id="conteudo">
        <section
          className="agent-hero agent-container"
          id="inicio"
          aria-labelledby="hero-title"
        >
          <div className="hero-copy">
            <h1 id="hero-title">{'Sua clínica investe para receber contatos.'.split(' ').map((word, index) => <React.Fragment key={index}><span className="hero-word"><span>{word}</span></span>{' '}</React.Fragment>)}</h1>
            <p className="hero-description">
              <strong>
                Agora, prepare cada conversa para virar um agendamento.
              </strong>{" "}
              Um agente de IA que recebe, esclarece e conduz o primeiro
              atendimento no WhatsApp, conectado à rotina da sua clínica.
            </p>
            <div className="hero-actions">
              <a className="agent-button" href={safeCtaUrl}>
                {ctaUrl
                  ? "Quero conhecer para minha clínica"
                  : "Ver o agente em ação"}
                <ArrowUpRight size={19} />
              </a>
              <a className="quiet-link" href="#como-funciona">
                Entenda como funciona <ArrowDown size={15} />
              </a>
            </div>
            <p className="hero-assurance">
              <span>
                <Check size={14} /> Implementado por nós
              </span>
              <span>
                <Check size={14} /> Personalizado para você
              </span>
            </p>
          </div>
          <div className="hero-visual">
            <div className="hero-visual-surface" />
            <div className="hero-stage">
              <div className="stage-caption">
                <span className="status-dot" /> Seu atendimento, em movimento{" "}
                <Sparkles size={15} />
                <button type="button" className="replay-animation" aria-label="Rever animação do atendimento" onClick={() => introAnimation.current?.restart()}><RotateCcw size={12} /> Rever</button>
              </div>
              <Demo compact />
              <div className="hero-outcome">
                <span className="outcome-icon">
                  <CalendarDays size={21} />
                </span>
                <span>
                  Um novo passo na conversa.<strong>Avaliação escolhida</strong>
                </span>
                <span className="outcome-check">
                  <Check size={15} />
                </span>
              </div>
            </div>
            <span className="hero-visual-note">
              Uma experiência ilustrativa do seu futuro atendimento.
            </span>
          </div>
        </section>

        <div className="agent-container">
          <div className="connection-strip">
            <p>
              O atendimento começa no WhatsApp.
              <br />
              <strong>A organização continua na SellClin.</strong>
            </p>
            <div>
              <span>
                <MessageCircle size={19} /> WhatsApp
              </span>
              <span className="connection-thread" aria-hidden="true" />
              <span>
                <span className="mini-sellclin">
                  <Plus size={19} />
                </span>{" "}
                SellClin
              </span>
              <span className="connection-thread" aria-hidden="true" />
              <span>
                <CalendarDays size={19} /> Sua agenda
              </span>
            </div>
          </div>
        </div>

        <section
          className="journey agent-container"
          id="como-funciona"
          aria-labelledby="journey-title"
        >
          <div className="section-intro">
            <h2 id="journey-title">
              Não é só responder.
              <br />É saber conduzir.
            </h2>
            <p>
              Uma boa conversa deixa o paciente seguro sobre o próximo passo.
              Seu agente é preparado para fazer isso com as informações da sua
              clínica.
            </p>
          </div>
          <div className="journey-track">
            <div className="journey-line" aria-hidden="true" />
            <article>
              <span className="journey-node">
                <MessageCircle size={23} />
              </span>
              <h3>
                O primeiro contato
                <br />é bem recebido.
              </h3>
              <p>
                Acolhe a mensagem e entende o que a pessoa procura, com o tom
                que combina com você.
              </p>
              <span className="journey-example">
                “Como posso te ajudar hoje?”
              </span>
            </article>
            <article>
              <span className="journey-node">
                <Sparkles size={23} />
              </span>
              <h3>
                As dúvidas encontram
                <br />
                respostas claras.
              </h3>
              <p>
                Serviços, localização e orientações iniciais, com base no que
                sua clínica autorizou.
              </p>
              <span className="journey-example">
                “Vou te explicar como funciona.”
              </span>
            </article>
            <article>
              <span className="journey-node">
                <CalendarDays size={23} />
              </span>
              <h3>
                A conversa ganha
                <br />
                um próximo passo.
              </h3>
              <p>
                Conduz a escolha de horários na SellClin e encaminha à equipe
                quando necessário.
              </p>
              <span className="journey-example">
                “Qual período fica melhor?”
              </span>
            </article>
          </div>
        </section>

        <section
          className="demonstration"
          id="demonstracao"
          aria-labelledby="demo-title"
        >
          <div className="agent-container demonstration-grid">
            <div className="demo-copy">
              <h2 id="demo-title">
                Menos “vou responder depois”.
                <br />
                Mais conversa acontecendo.
              </h2>
              <p>
                Experimente três situações do dia a dia. Escolha um assunto na
                conversa ao lado e veja como o atendimento pode seguir.
              </p>
              <a href="#demo-interativo" className="demo-instruction">
                <span className="demo-orbit">
                  <ArrowUpRight size={23} />
                </span>{" "}
                Você escolhe o próximo passo.
              </a>
              <p className="demo-disclaimer">
                Demonstração guiada, sem IA ao vivo.
                <br />
                Nenhuma mensagem ou reserva é enviada.
              </p>
            </div>
            <div id="demo-interativo" className="interactive-demo-wrap">
              <Demo
                onConfirm={(slot) => {
                  setExampleSlot(slot);
                  setResultView("agenda");
                }}
              />
            </div>
          </div>
        </section>

        <section
          className="system-result agent-container"
          id="resultado-sellclin"
          aria-labelledby="result-title"
        >
          <div className="result-copy">
            <h2 id="result-title">
              A conversa avança.
              <br />
              Sua operação acompanha.
            </h2>
            <p>
              O atendimento não termina em uma resposta no WhatsApp. Na
              SellClin, sua equipe encontra o contato, acompanha o histórico e
              consulta os horários confirmados.
            </p>
            <div
              className="result-controls"
              aria-label="Explore o resultado na SellClin"
            >
              {(
                [
                  [
                    "lead",
                    ContactRound,
                    "O lead, organizado.",
                    "O contato e o interesse reunidos para a equipe.",
                  ],
                  [
                    "history",
                    History,
                    "O contexto, preservado.",
                    "A conversa disponível para continuar o atendimento.",
                  ],
                  [
                    "agenda",
                    CalendarDays,
                    "O horário, na agenda.",
                    "A reserva confirmada ligada ao contato.",
                  ],
                ] as const
              ).map(([key, Icon, title, description]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={resultView === key}
                    onClick={() => chooseResult(key)}
                >
                  <Icon size={21} />
                  <span>
                    <strong>{title}</strong>
                    <small>{description}</small>
                  </span>
                  <ArrowRight size={16} />
                </button>
              ))}
            </div>
          </div>
          <div className="result-window">
            <div className="result-window-bar">
              <img src="/logo-site.png" alt="SellClin" width="92" height="28" />
              <span>Prévia ilustrativa</span>
            </div>
            <div
              className="result-window-body"
              aria-live="polite"
              aria-atomic="true"
            >
              <div className="result-contact">
                <span className="result-avatar">MO</span>
                <div>
                  <strong>Marina Oliveira</strong>
                  <small>Contato do WhatsApp</small>
                </div>
                <span className="result-label">Avaliação</span>
              </div>
              {resultView === "lead" && (
                <div className="result-pane">
                  <h3>Informações do lead</h3>
                  <dl>
                    <div>
                      <dt>Interesse informado</dt>
                      <dd>Avaliação na clínica</dd>
                    </div>
                    <div>
                      <dt>Origem do contato</dt>
                      <dd>WhatsApp</dd>
                    </div>
                    <div>
                      <dt>Histórico de atendimento</dt>
                      <dd>Disponível em Conversas</dd>
                    </div>
                  </dl>
                  <div className="result-note">
                    <ContactRound size={17} />
                    <p>
                      Um contato identificado.
                      <br />
                      <strong>Um ponto de partida para sua equipe.</strong>
                    </p>
                  </div>
                </div>
              )}
              {resultView === "history" && (
                <div className="result-pane">
                  <h3>O contexto da conversa</h3>
                  <ol className="result-history">
                    <li>
                      <MessageCircle size={16} />
                      <div>
                        <strong>Marina entrou em contato</strong>
                        <p>“Gostaria de marcar uma avaliação.”</p>
                      </div>
                    </li>
                    <li>
                      <Sparkles size={16} />
                      <div>
                        <strong>O agente conduziu o atendimento</strong>
                        <p>Esclareceu o próximo passo e apresentou opções.</p>
                      </div>
                    </li>
                    <li>
                      <CalendarDays size={16} />
                      <div>
                        <strong>Marina confirmou um horário</strong>
                        <p>{exampleSlot}, para avaliação.</p>
                      </div>
                    </li>
                  </ol>
                  <p className="result-context-note">
                    A equipe continua de onde a conversa parou.
                  </p>
                </div>
              )}
              {resultView === "agenda" && (
                <div className="result-pane">
                  <div className="result-agenda-heading">
                    <h3>Agenda da clínica</h3>
                    <span>
                      <Check size={12} /> Agendado
                    </span>
                  </div>
                  <div className="result-appointment">
                    <div>
                      <CalendarDays size={24} />
                      <strong>{exampleSlot}</strong>
                    </div>
                    <h4>Avaliação · Marina Oliveira</h4>
                    <p>Horário escolhido e confirmado pelo contato.</p>
                    <div className="result-appointment-link">
                      <ContactRound size={14} /> Vinculado ao contato na
                      SellClin
                    </div>
                  </div>
                  <div className="result-note">
                    <ShieldCheck size={17} />
                    <p>
                      A disponibilidade é conferida novamente
                      <br />
                      <strong>antes de gravar o agendamento.</strong>
                    </p>
                  </div>
                </div>
              )}
            </div>
            <p className="result-disclaimer">
              Exemplo com dados fictícios. O funcionamento depende das regras e
              conexões configuradas na implementação.
            </p>
          </div>
        </section>

        <section
          className="human-section agent-container"
          aria-labelledby="human-title"
        >
          <div className="human-visual" aria-hidden="true">
            <div className="handoff-top">
              <span className="handoff-symbol">
                <Headphones size={29} />
              </span>
              <span>
                Atendimento compartilhado
                <small>IA e equipe, na mesma conversa.</small>
              </span>
            </div>
            <div className="handoff-message">Prefiro falar com a recepção.</div>
            <div className="handoff-event">
              <span />
              <Users size={16} /> Atendimento assumido pela equipe
            </div>
            <div className="handoff-reply">
              <span className="team-avatar">R</span>
              <p>
                Olá! Sou da recepção.
                <br />
                Vou continuar te ajudando por aqui.
              </p>
            </div>
          </div>
          <div className="human-copy">
            <h2 id="human-title">
              Sua equipe continua
              <br />
              no controle.
            </h2>
            <p>
              Automatizar o primeiro contato não significa perder a proximidade.
              Quando a conversa pede uma pessoa, sua equipe assume na SellClin.
            </p>
            <ul>
              <li>
                <Check size={17} /> Assuma o atendimento quando precisar.
              </li>
              <li>
                <Check size={17} /> Acompanhe o histórico da conversa.
              </li>
              <li>
                <Check size={17} /> Retome o agente no momento certo.
              </li>
            </ul>
            <div className="clinical-note">
              <ShieldCheck size={19} />
              <p>
                Pré-atendimento e agendamento.
                <br />
                <strong>O cuidado clínico continua com o profissional.</strong>
              </p>
            </div>
          </div>
        </section>

        <section
          className="implementation"
          id="implementacao"
          aria-labelledby="implementation-title"
        >
          <div className="agent-container">
            <div className="section-intro">
              <h2 id="implementation-title">
                Não é mais uma ferramenta
                <br />
                para você configurar.
              </h2>
              <p>
                Você recebe um agente preparado para a sua rotina, com
                informações, conexões e atendimento revisados. Nós conduzimos a
                implementação; sua clínica fornece as informações e aprova a
                experiência.
              </p>
            </div>
            <div className="implementation-steps">
              {[
                [
                  "Organizamos suas informações.",
                  "Reunimos serviços, valores autorizados, localização, dúvidas frequentes e regras de encaminhamento.",
                ],
                [
                  "Personalizamos e conectamos.",
                  "Preparamos o tom de voz e as respostas, conectamos o WhatsApp e configuramos o agendamento na SellClin conforme o escopo.",
                ],
                [
                  "Validamos antes de ativar.",
                  "Simulamos dúvidas, passagem para humano e escolha de horários. Sua clínica revisa o atendimento antes da ativação.",
                ],
                [
                  "Preparamos sua equipe.",
                  "Orientamos como acompanhar os contatos, assumir conversas e consultar os agendamentos, com acompanhamento da ativação.",
                ],
              ].map(([title, body], i) => (
                <article key={title}>
                  <span className="step-number">{i + 1}</span>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </article>
              ))}
            </div>
            <div className="implementation-delivery">
              <ShieldCheck size={21} />
              <p>
                <strong>
                  A entrega é o atendimento preparado para operar.
                </strong>
                <span>
                  Você não recebe apenas um acesso: participa de uma
                  implementação com configuração, testes e orientação. Escopo e
                  condições são definidos na proposta.
                </span>
              </p>
            </div>
          </div>
        </section>

        <section
          className="agent-faq agent-container"
          aria-labelledby="faq-title"
        >
          <div>
            <h2 id="faq-title">
              Antes do
              <br />
              primeiro oi.
            </h2>
            <p>
              O que você precisa saber
              <br />
              sobre seu agente.
            </p>
          </div>
          <div className="faq-list">
            {faqs.map(([question, answer], index) => (
              <div className="faq-item" key={question}>
                <h3>
                  <button
                    type="button"
                    aria-expanded={openFaq === index}
                    aria-controls={`faq-answer-${index}`}
                    id={`faq-question-${index}`}
                    onClick={() => setOpenFaq(openFaq === index ? null : index)}
                  >
                    {question}
                    <Plus
                      size={19}
                      className={openFaq === index ? "faq-plus--open" : ""}
                    />
                  </button>
                </h3>
                <div
                  id={`faq-answer-${index}`}
                  role="region"
                  aria-labelledby={`faq-question-${index}`}
                  hidden={openFaq !== index}
                >
                  <p>{answer}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="final-cta agent-container">
          <div className="final-cta-inner">
            <span className="final-mark" aria-hidden="true">
              <MessageCircle size={48} strokeWidth={1.4} />
            </span>
            <h2>
              O próximo “oi” pode
              <br />
              ser o começo de tudo.
            </h2>
            <p>
              Prepare sua clínica para receber melhor
              <br />
              cada nova conversa.
            </p>
            <a className="agent-button agent-button--dark" href={safeCtaUrl}>
              {ctaUrl
                ? "Quero conhecer para minha clínica"
                : "Conhecer o atendimento na prática"}
              <ArrowUpRight size={19} />
            </a>
            <span className="final-small">
              Tecnologia da SellClin. Atendimento com a sua identidade.
            </span>
          </div>
        </section>
      </main>
      <footer className="agent-footer agent-container">
        <img src="/logo-site.png" alt="SellClin" width="109" height="32" />
        <span>Mais conexão em cada conversa.</span>
        <div>
          <a href="/politica-de-privacidade">Privacidade</a>
          <span>© {new Date().getFullYear()} SellClin</span>
        </div>
      </footer>
    </div>
  );
}
