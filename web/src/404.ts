import './styles/global.css';

const link = document.getElementById('home-link');
if (link instanceof HTMLAnchorElement) {
  link.href = import.meta.env.BASE_URL;
}
