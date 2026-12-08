# Eientsukana

## Веб-версия для Windows

1. Установите Python 3.12 или новее и запустите `Eientsukana-web.bat`. Приложение откроется по адресу [127.0.0.1:8765](http://127.0.0.1:8765/).
2. Откройте настройки и вставьте **Key Secret** из [Cloud.ru Foundation Models](https://cloud.ru/docs/foundation-models/ug/topics/guides__api-keys-create).
3. Нажмите «Загрузить модели», выберите модель и нажмите «Сохранить». Теперь можно отправить сообщение в чат справа.

Ключ и модель сохраняются в `%LOCALAPPDATA%\Eientsukana\settings.sqlite3`. Windows DPAPI шифрует ключ для текущей учётной записи. Приложение доступно через локальный адрес Windows. Сообщения отправляются в API Cloud.ru и видны в чате до перезагрузки страницы.

`Eientsukana.bat` открывает консоль для работы с `Eientsukana.db`.
