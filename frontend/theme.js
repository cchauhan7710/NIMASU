(() => {
  const preference = matchMedia('(prefers-color-scheme: dark)');
  const route = location.pathname.replace(/\/$/, '');
  document.documentElement.dataset.shopPage = ['\/cart', '\/admin'].includes(route) ? 'interior' : 'storefront';
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      button.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
    });
  }
  const getTheme = () => localStorage.getItem('nimasu_theme') || (preference.matches ? 'dark' : 'light');
  applyTheme(getTheme());
  preference.addEventListener('change', () => applyTheme(getTheme()));
  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(getTheme());
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      button.addEventListener('click', () => {
        const theme = getTheme() === 'dark' ? 'light' : 'dark';
        localStorage.setItem('nimasu_theme', theme);
        applyTheme(theme);
      });
    });
  });
})();
