**TaskFlow**
A multi-user to-do-list application that allows users to create tasks / lists of tasks, organize / manage them and track deadlines.

**Features**
Account registration and login.
Create, edit, delete and organize tasks.
Manage multiple lists.
Set task deadlines and due times.
Drag-and-drop task reordering.
Dark and light themes.

**Technology Stack**
Backend:	Python and FastAPI
Database:	SQLite
Frontend:	HTML5, CSS3, JavaScript
Authentication:	Scrypt, session tokens
Progressive Web App:	Service Worker, Web App Manifest
Server:	Uvicorn

**Hosting Service**
Railway

**Running Locally**
git clone <https://github.com/Arafa-maleek/TaskFlow>
cd TaskFlow
python -m venv venv
venv\Scripts\activate
pip install -r requirement.txt
uvicorn main:app --reload

**Test Account**
username: arafa001@gmail.com
password: 123456
