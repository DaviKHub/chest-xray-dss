FROM nginx:alpine

COPY web/ /usr/share/nginx/html/
COPY services/frontend/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
