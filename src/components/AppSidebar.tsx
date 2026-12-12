import { useAuth } from '@/contexts/AuthContext';
import { useLayout } from '@/contexts/LayoutContext';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { useState, useEffect } from 'react';
import { getImageUrl } from '@/lib/api';

const menuItems = [
  {
    title: 'Dashboard',
    url: '/painel',
    icon: 'grid_view', // More geometric and modern than 'dashboard'
    moduleCode: 'dashboard',
  },
  {
    title: 'Clientes',
    url: '/pacientes',
    icon: 'group', // Better than 'person_search' (detective)
    moduleCode: 'clientes',
  },
  {
    title: 'Leads',
    url: '/oportunidades',
    icon: 'person_add',
    moduleCode: 'clientes',
  },
  {
    title: 'Agenda',
    url: '/agenda',
    icon: 'calendar_month', // Has a grid, looks more modern than 'calendar_today'
    moduleCode: 'agendamentos',
  },
  {
    title: 'Comercial',
    url: '/comercial',
    icon: 'filter_alt', // Real funnel shape instead of 3 lines ('filter_list')
    moduleCode: 'funnel',
  },
  {
    title: 'Tarefas',
    url: '/tarefas',
    icon: 'task_alt',
    moduleCode: 'tarefas',
  },
  {
    title: 'Conversas',
    url: '/conversas',
    icon: 'message',
    moduleCode: 'conversas',
  },
  {
    title: 'Templates',
    url: '/modelos',
    icon: 'text_snippet',
    moduleCode: 'conversas',
  },

  {
    title: 'Metas',
    url: '/metas',
    icon: 'track_changes', // Target/bullseye is better for goals than 'trending_up'
    moduleCode: 'metas',
  },
  {
    title: 'Campanhas',
    url: '/campanhas',
    icon: 'rocket_launch', // Much cooler for marketing/campaigns than 'campaign' (megaphone)
    moduleCode: 'campanhas',
  },
  {
    title: 'Integrações',
    url: '/integracoes',
    icon: 'extension', // Puzzle piece is universally understood for integrations
    moduleCode: 'integrations',
    ownerOnly: true,
  },
];

const TABLET_SIDEBAR_QUERY = '(min-width: 720px) and (max-width: 1279px)';

export function AppSidebar() {
  const { professional, logout, hasModuleAccess, hasPermission, permissionsLoaded, switchCompany } = useAuth();
  const { isMobileSidebarOpen, setMobileSidebarOpen, isSidebarCollapsed: desktopCollapsed, setSidebarCollapsed } = useLayout();
  const navigate = useNavigate();
  const location = useLocation();
  const [isTablet, setIsTablet] = useState(() => window.matchMedia(TABLET_SIDEBAR_QUERY).matches);
  const [tabletExpanded, setTabletExpanded] = useState(false);
  const [companyMenuOpen, setCompanyMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const isSidebarCollapsed = isTablet ? !tabletExpanded : desktopCollapsed;

  const filteredMenuItems = menuItems.filter((item) => {
    if ((item as any).ownerOnly && !['admin', 'profissional'].includes(String(professional?.role))) {
      return false;
    }

    if ((item as any).skipPermission) {
      return true;
    }

    if (!permissionsLoaded) return false;
    
    const hasAccess = hasModuleAccess(item.moduleCode);
    if (!hasAccess) return false;

    if (item.url === '/pacientes' && !hasPermission('clientes', 'verClientes')) {
      return false;
    }
    if (item.url === '/oportunidades' && !hasPermission('clientes', 'verLeads')) {
      return false;
    }

    return true;
  });

  const handleLogout = () => {
    logout();
    navigate('/entrar');
  };

  useEffect(() => {
    setMobileSidebarOpen(false);
  }, [location.pathname, setMobileSidebarOpen]);

  useEffect(() => {
    const tablet = window.matchMedia(TABLET_SIDEBAR_QUERY);
    const update = () => setIsTablet(tablet.matches);
    update();
    tablet.addEventListener('change', update);
    return () => tablet.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!isMobileSidebarOpen) return;
    const fixedSidebar = window.matchMedia('(min-width: 720px)');
    const closeDrawerOnResize = () => { if (fixedSidebar.matches) setMobileSidebarOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMobileSidebarOpen(false); };
    fixedSidebar.addEventListener('change', closeDrawerOnResize);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      fixedSidebar.removeEventListener('change', closeDrawerOnResize);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isMobileSidebarOpen, setMobileSidebarOpen]);

  return (
    <>
      <div className="app-mobile-header z-40 h-14 w-full shrink-0 items-center border-b border-slate-100 bg-white px-4 sm:h-16">
        <button
          type="button"
          aria-label="Abrir menu"
          aria-controls="app-sidebar"
          aria-expanded={isMobileSidebarOpen}
          onClick={() => setMobileSidebarOpen(true)}
          className="flex items-center justify-center w-10 h-10 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-50 transition-colors mr-2"
        >
          <span className="material-symbols-outlined text-2xl">menu</span>
        </button>
        <Link to="/painel" className="flex items-center">
          <img
            alt="SellClin Logo"
            className="h-6 w-auto object-contain translate-y-0.5"
            src="/logo-site.png"
          />
        </Link>
      </div>

      {isMobileSidebarOpen && (
        <div 
          className="app-mobile-overlay fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      {/* Sidebar Container */}
      <aside id="app-sidebar" aria-label="Menu principal" data-open={isMobileSidebarOpen} data-collapsed={isSidebarCollapsed}
        className="app-sidebar z-50 flex min-h-0 shrink-0 flex-col border-r border-slate-100 bg-white text-slate-700 shadow-[2px_0_10px_rgba(0,0,0,0.02)]">
        
        {/* Sidebar Header */}
        <div className={cn(
          "py-6 flex items-center shrink-0 transition-all duration-300 mb-2",
          isSidebarCollapsed && !isMobileSidebarOpen ? "flex-col gap-4 px-2" : "justify-between px-6"
        )}>
          {isSidebarCollapsed && !isMobileSidebarOpen ? (
             <Link to="/painel" className="transition-transform hover:scale-110">
               <img
                 src="/SELLCLIN%20LOGOTIPO.png"
                 alt="SellClin Logo"
                 className="w-8 h-8 object-contain"
               />
             </Link>
          ) : (
            <Link to="/painel" className="flex-1">
              <img 
                alt="SellClin Logo"
                className="h-6 w-auto object-contain max-w-[140px] translate-y-0.5" 
                src="/logo-site.png"
              />
            </Link>
          )}

          <button
            type="button"
            onClick={() => isTablet ? setTabletExpanded(isSidebarCollapsed) : setSidebarCollapsed(!isSidebarCollapsed)}
            className="app-sidebar-collapse items-center justify-center w-9 h-9 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-50 transition-all"
            title={isSidebarCollapsed ? "Expandir Menu" : "Recolher Menu"}
            aria-label={isSidebarCollapsed ? "Expandir menu" : "Recolher menu"}
          >
            <span className="material-symbols-outlined text-[22px]">
              {isSidebarCollapsed ? 'left_panel_open' : 'left_panel_close'}
            </span>
          </button>

          <button 
            type="button"
            aria-label="Fechar menu"
            className="app-mobile-close text-slate-400 hover:text-slate-700 p-2"
            onClick={() => setMobileSidebarOpen(false)}
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        
        <div className="mx-6 h-px bg-gradient-to-r from-transparent via-slate-200 to-transparent opacity-60 mb-2" />
        
        {/* Clinic Switcher */}
        {Array.isArray(professional?.companies) && professional.companies.length > 0 && (
          <div className="px-4 py-2 relative z-50">
            {/* Unified Animated Clinic Switcher */}
            <div className="relative group/company flex flex-col w-full">
              <button 
                onClick={() => setCompanyMenuOpen(!companyMenuOpen)}
                className={cn(
                  "flex items-center transition-all duration-300 ease-in-out rounded-xl text-left group h-10 overflow-hidden",
                  isSidebarCollapsed && !isMobileSidebarOpen 
                    ? "w-10 mx-auto justify-center text-slate-500 hover:bg-slate-50 hover:text-slate-900" 
                    : "w-full px-3 justify-between bg-transparent hover:bg-slate-50"
                )}
                title={isSidebarCollapsed && !isMobileSidebarOpen ? "Mudar de Clínica" : undefined}
              >
                <div className="flex items-center overflow-hidden">
                  <span className={cn(
                    "material-symbols-outlined shrink-0 transition-all duration-300 ease-in-out",
                    isSidebarCollapsed && !isMobileSidebarOpen ? "text-[22px]" : "text-[20px] text-slate-400 group-hover:text-slate-700"
                  )}>storefront</span>
                  <span className={cn(
                    "text-xs font-semibold text-slate-700 group-hover:text-slate-900 transition-all duration-300 ease-in-out truncate",
                    isSidebarCollapsed && !isMobileSidebarOpen ? "max-w-0 opacity-0 ml-0 pointer-events-none" : "max-w-[150px] opacity-100 ml-3"
                  )}>
                    {Array.isArray(professional?.companies) ? professional.companies.find(c => c.id === professional?.companyId)?.name || professional?.companyName || 'Clínica' : professional?.companyName || 'Clínica'}
                  </span>
                </div>
                <span className={cn(
                  "material-symbols-outlined text-[18px] text-slate-400 group-hover:text-slate-600 transition-all duration-300 ease-in-out shrink-0 overflow-hidden",
                  isSidebarCollapsed && !isMobileSidebarOpen ? "max-w-0 opacity-0 ml-0 pointer-events-none" : "max-w-[24px] opacity-100 ml-1"
                )}>
                  expand_more
                </span>
              </button>
              
              {companyMenuOpen && (
                <div className={cn(
                  "absolute bg-white rounded-xl shadow-xl border border-slate-200 py-2 text-slate-700 animate-fade-in-up z-[100] transition-all duration-300",
                  isSidebarCollapsed && !isMobileSidebarOpen ? "left-13 top-0 w-60" : "top-10 left-0 right-0"
                )}>
                  <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/50">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Mudar de Clínica</p>
                  </div>
                  <div className="max-h-48 overflow-y-auto py-1">
                    {Array.isArray(professional?.companies) && professional.companies.map((company) => (
                      <button
                        key={company.id}
                        onClick={() => {
                          setCompanyMenuOpen(false);
                          switchCompany(company.id);
                        }}
                        className={cn(
                          "w-full flex items-center gap-3 px-4 py-2.5 text-xs font-semibold transition-colors text-left",
                          company.id === professional.companyId 
                            ? "bg-primary/5 text-primary" 
                            : "text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                        )}
                      >
                        <span className="material-symbols-outlined text-[16px] shrink-0">
                          {company.id === professional.companyId ? 'check_circle' : 'business'}
                        </span>
                        <span className="truncate">{company.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
        
        {Array.isArray(professional?.companies) && professional.companies.length > 0 && (
          <div className="mx-6 h-px bg-gradient-to-r from-transparent via-slate-200 to-transparent opacity-60 my-1" />
        )}
        
        <div className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-y-contain scrollbar-hide py-2 space-y-1 transition-all",
          isSidebarCollapsed && !isMobileSidebarOpen ? "px-2" : "px-4"
        )}>
          {filteredMenuItems.map((item) => {
            const isActive = location.pathname === item.url || (item.url !== '/painel' && location.pathname.startsWith(item.url));
            const showOnlyIcons = isSidebarCollapsed && !isMobileSidebarOpen;

            return (
              <Link
                key={item.title}
                to={item.url}
                aria-label={item.title}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setMobileSidebarOpen(false)}
                className={cn(
                  "flex items-center transition-all duration-300 ease-in-out rounded-xl overflow-hidden group/item h-10",
                  showOnlyIcons ? "w-10 mx-auto justify-center px-0" : "w-full px-3",
                  isActive 
                    ? 'bg-slate-50 text-slate-900' 
                    : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'
                )}
                title={showOnlyIcons ? item.title : undefined}
              >
                <span className={cn(
                  "material-symbols-outlined shrink-0 transition-transform duration-300 ease-in-out",
                  showOnlyIcons ? "text-[22px]" : "text-[18px]",
                  isActive ? "text-secondary" : "group-hover/item:scale-110"
                )}>{item.icon}</span>
                
                <span className={cn(
                  "truncate text-xs font-semibold tracking-wide font-headline transition-all duration-300 ease-in-out whitespace-nowrap overflow-hidden",
                  showOnlyIcons ? "max-w-0 opacity-0 ml-0 pointer-events-none" : "max-w-[200px] opacity-100 ml-3",
                  isActive ? "font-bold" : ""
                )}>{item.title}</span>
              </Link>
            );
          })}
        </div>
        
        {/* Profile Footer */}
        <div className={cn(
          "p-4 mt-auto shrink-0 relative",
          isSidebarCollapsed && !isMobileSidebarOpen ? "p-2 flex justify-center" : "p-4"
        )}>
          {/* Unified Animated Profile Footer */}
          <div className="relative group/profile flex flex-col w-full">
            <button 
              onClick={() => setProfileMenuOpen(!profileMenuOpen)}
              className={cn(
                "flex items-center transition-all duration-300 ease-in-out overflow-hidden group",
                isSidebarCollapsed && !isMobileSidebarOpen 
                  ? "w-10 h-10 rounded-full mx-auto justify-center hover:ring-2 hover:ring-primary/20 bg-slate-50 border border-slate-200" 
                  : "w-full rounded-xl justify-between bg-transparent hover:bg-slate-50 px-2 py-2"
              )}
            >
              <div className="flex items-center overflow-hidden">
                <div className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center shrink-0 overflow-hidden">
                  {professional?.photoUrl ? (
                    <img src={getImageUrl(professional.photoUrl)} alt={professional.name} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-xs font-bold text-slate-500">
                      {professional?.name ? String(professional.name).trim().split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase() : 'U'}
                    </span>
                  )}
                </div>
                <div className={cn(
                  "flex flex-col items-start overflow-hidden transition-all duration-300 ease-in-out whitespace-nowrap",
                  isSidebarCollapsed && !isMobileSidebarOpen ? "max-w-0 opacity-0 ml-0 pointer-events-none" : "max-w-[150px] opacity-100 ml-3"
                )}>
                  <span className="text-xs font-bold text-slate-700 group-hover:text-slate-900 transition-colors truncate w-full text-left">
                    {professional?.name || 'Usuário'}
                  </span>
                  <span className="text-[10px] text-slate-400 group-hover:text-slate-500 transition-colors truncate w-full text-left">
                    {professional?.specialization || 'Profissional'}
                  </span>
                </div>
              </div>
              
              <span className={cn(
                "material-symbols-outlined text-[20px] text-slate-400 group-hover:text-slate-600 transition-all duration-300 ease-in-out shrink-0 overflow-hidden",
                isSidebarCollapsed && !isMobileSidebarOpen ? "max-w-0 opacity-0 ml-0 pointer-events-none" : "max-w-[24px] opacity-100 ml-1"
              )}>
                expand_less
              </span>
            </button>

            {profileMenuOpen && (
              <div className={cn(
                "absolute bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 text-slate-700 animate-fade-in-up z-[100] transition-all duration-300",
                isSidebarCollapsed && !isMobileSidebarOpen ? "left-12 bottom-0 w-48" : "bottom-14 left-0 right-0"
              )}>
                <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/50">
                  <p className="text-xs font-bold text-slate-800 truncate">{professional?.name || 'Usuário'}</p>
                  <p className="text-[10px] text-slate-500 truncate mt-0.5">{professional?.email}</p>
                </div>
                <div className="py-1">
                  <Link
                    to="/configuracoes?tab=perfil"
                    onClick={() => setProfileMenuOpen(false)}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                  >
                    <span className="material-symbols-outlined text-[16px] text-slate-400">person</span>
                    Meu Perfil
                  </Link>
                  {(professional?.role === 'admin' || professional?.role === 'profissional' || hasModuleAccess('administracao_clinica')) && (
                    <Link
                      to="/configuracoes"
                      onClick={() => setProfileMenuOpen(false)}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                    >
                      <span className="material-symbols-outlined text-[16px] text-slate-400">settings</span>
                      Configurações
                    </Link>
                  )}
                  <div className="border-t border-slate-100 my-1" />
                  <button
                    onClick={() => {
                      setProfileMenuOpen(false);
                      handleLogout();
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-xs font-semibold text-red-500 hover:bg-red-50 hover:text-red-600 transition-colors text-left"
                  >
                    <span className="material-symbols-outlined text-[16px] text-slate-400">logout</span>
                    Sair
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}
