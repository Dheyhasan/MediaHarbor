import Header from "../components/Header";
import UrlInput from "../components/UrlInput";

function Home() {
  return (
    <div className="w-screen min-h-screen bg-gray-900 text-white flex items-center justify-center px-6">
      <div className="flex flex-col items-center text-center space-y-10 max-w-2xl w-full">
        <Header />
        <UrlInput />
      </div>
    </div>
  );
}

export default Home;
